// oxlint-disable effecttsgo/node-builtin-import -- rollouts are streamed and cache invalidation requires filesystem ctime.
import * as NodeReadline from "node:readline";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";

import type {
  OrchestrationV2ContextBreakdownCategoryKind as Kind,
  OrchestrationV2GetThreadContextBreakdownResult as Result,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  ContextCategories,
  cacheEntry,
  calibratedBreakdown,
  estimateTokens,
  fingerprint,
  type ReportedContext,
} from "./contextBreakdown.ts";

const paths = new Map<string, string>();
const parsed = new Map<string, { version: string; raw: Result | null }>();

async function findRollout(directory: string, id: string, depth = 0): Promise<string | null> {
  const entries = await NodeFSP.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const file of entries) {
    if (
      file.isFile() &&
      (file.name.endsWith("-" + id + ".jsonl") || file.name.endsWith("_" + id + ".jsonl"))
    )
      return NodePath.join(directory, file.name);
  }
  if (depth < 3) {
    const dates = entries
      .filter((entry) => entry.isDirectory() && /^\d{2,4}$/.test(entry.name))
      .sort((a, b) => b.name.localeCompare(a.name));
    for (const date of dates) {
      const found = await findRollout(NodePath.join(directory, date.name), id, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function visible(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(visible).filter(Boolean).join("\n");
  const object = record(value);
  return typeof object.text === "string" ? object.text : "";
}
function tokenCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

class ActiveWindow {
  readonly categories = new ContextCategories();
  private readonly tools = new Map<string, number>();
  private sawBase = false;
  add(value: unknown, basePrefix: string) {
    const item = record(value);
    const content = visible(item.content ?? item.text).trim();
    let group: Kind = "messages";
    let label: string;
    let tokens = estimateTokens(content);
    switch (item.type) {
      case "message":
        if (item.role === "developer" || item.role === "system") {
          if (content.startsWith("## Memory")) {
            group = "memory";
            label = "Memory";
          } else {
            group = "system_prompt";
            if (basePrefix && content.startsWith(basePrefix)) {
              this.sawBase = true;
              label = "Base instructions";
            } else if (/^<permissions?[_ >]/i.test(content)) label = "Permissions";
            else if (/^<multi[_-]agent/i.test(content)) label = "Multi-agent";
            else if (/^<t3[_-]code/i.test(content)) label = "T3 Code instructions";
            else label = "Developer instructions";
          }
        } else if (
          item.role === "user" &&
          (content.startsWith("# AGENTS.md") ||
            content.includes("<INSTRUCTIONS>") ||
            content.startsWith("<environment_context>"))
        ) {
          group = "rules";
          label = content.startsWith("<environment_context>") ? "Environment context" : "AGENTS.md";
        } else if (item.role === "user" && content.startsWith("<skill>")) {
          group = "skills";
          label = content.match(/<name>([^<]+)<\/name>/)?.[1] ?? "Skills";
        } else label = item.role === "assistant" ? "Assistant messages" : "User messages";
        break;
      case "additional_tools": {
        const declarations = item.tools ?? item.additional_tools;
        for (const declaration of Array.isArray(declarations) ? declarations : []) {
          const tool = record(declaration);
          const name = tool.namespace ?? tool.name ?? record(tool.function).name;
          if (typeof name === "string") this.tools.set(name, estimateTokens(JSON.stringify(tool)));
        }
        return;
      }
      case "configuration_update":
        group = "system_prompt";
        label = "Configuration";
        tokens = estimateTokens(JSON.stringify(item));
        break;
      case "agent_message":
        label = "Assistant messages";
        tokens = estimateTokens(content || visible(item.message));
        break;
      case "custom_tool_call":
      case "function_call":
        label = "Tool calls";
        tokens = estimateTokens(
          JSON.stringify(item.arguments ?? item.input ?? "") + String(item.name ?? ""),
        );
        break;
      case "function_call_output":
      case "custom_tool_call_output":
        label = "Tool results";
        tokens = estimateTokens(
          typeof item.output === "string"
            ? item.output
            : visible(item.output) || JSON.stringify(item.output ?? ""),
        );
        break;
      case "compaction":
        label = "Compacted history";
        tokens = estimateTokens(content || visible(item.summary) || visible(item.message)) || 128;
        break;
      case "reasoning":
        label = "Reasoning";
        tokens = estimateTokens(visible(item.summary));
        break;
      default:
        return;
    }
    this.categories.add(group, tokens, label);
  }
  finish(baseTokens: number) {
    if (!this.sawBase) this.categories.add("system_prompt", baseTokens, "Base instructions");
    for (const [name, tokens] of this.tools) {
      const mcp = name.startsWith("mcp__");
      this.categories.add(mcp ? "mcp_tools" : "tools", tokens, mcp ? name.slice(5) : name);
    }
    return this.categories.categories();
  }
}

async function parseRollout(path: string): Promise<Result | null> {
  let window = new ActiveWindow();
  let basePrefix = "";
  let baseTokens = 0;
  let used: number | null = null;
  let max: number | null = null;
  let model: string | null = null;
  const stream = NodeFS.createReadStream(path, { encoding: "utf8" });
  const lines = NodeReadline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let entry: Record<string, unknown>;
      try {
        entry = record(JSON.parse(line));
      } catch {
        continue;
      }
      const payload = record(entry.payload);
      if (entry.type === "session_meta") {
        const base = visible(payload.base_instructions).trim();
        basePrefix = base.slice(0, 160);
        baseTokens = estimateTokens(base);
      } else if (entry.type === "turn_context" && typeof payload.model === "string")
        model = payload.model;
      else if (entry.type === "event_msg" && payload.type === "token_count") {
        const info = record(payload.info);
        const usage = record(info.last_token_usage);
        used = tokenCount(usage.total_tokens) ?? tokenCount(usage.input_tokens) ?? used;
        max = tokenCount(info.model_context_window) || max;
      } else if (entry.type === "compacted") {
        window = new ActiveWindow();
        if (Array.isArray(payload.replacement_history)) {
          for (const item of payload.replacement_history) window.add(item, basePrefix);
        } else window.add({ ...payload, type: "compaction" }, basePrefix);
      } else if (entry.type === "response_item") window.add(payload, basePrefix);
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  const categories = window.finish(baseTokens);
  if (!categories.length) return null;
  return {
    status: "available",
    source: "estimated",
    provider: ProviderDriverKind.make("codex"),
    model,
    usedTokens: used,
    maxTokens: max,
    totalCategoryTokens: categories.reduce((sum, c) => sum + c.tokens, 0),
    categories,
  };
}

export async function readCodexContextBreakdown(
  input: ReportedContext & { sharedHomePath: string; sessionId: string },
): Promise<Result | null> {
  const { sharedHomePath, sessionId } = input;
  if (!/^[\w-]+$/.test(sessionId)) return null;
  const key = NodePath.join(sharedHomePath, sessionId);
  let path = paths.get(key);
  let info = path && (await NodeFSP.lstat(path).catch(() => null));
  if (!info || !info.isFile()) {
    path =
      (await findRollout(NodePath.join(sharedHomePath, "sessions"), sessionId)) ??
      (await findRollout(NodePath.join(sharedHomePath, "archived_sessions"), sessionId)) ??
      undefined;
    if (!path) return null;
    cacheEntry(paths, key, path);
    info = await NodeFSP.lstat(path).catch(() => null);
  }
  if (!path || !info || !info.isFile()) return null;
  const version = fingerprint(info);
  let entry = parsed.get(path);
  if (entry?.version !== version) {
    const raw = await parseRollout(path).catch(() => null);
    entry = { version, raw };
    cacheEntry(parsed, path, entry);
  }
  return entry.raw && calibratedBreakdown(entry.raw, input);
}

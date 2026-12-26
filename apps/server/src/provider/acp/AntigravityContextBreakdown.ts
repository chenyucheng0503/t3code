// oxlint-disable effecttsgo/node-builtin-import -- node:sqlite opens native databases read-only and the cache includes WAL ctime.
import * as NodeSqlite from "node:sqlite";
import * as NodeFSP from "node:fs/promises";

import type {
  OrchestrationV2ContextBreakdownCategoryKind as Kind,
  OrchestrationV2GetThreadContextBreakdownResult as Result,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  ContextCategories,
  allocateTokens,
  cacheEntry,
  calibratedBreakdown,
  estimateTokens,
  fingerprint,
  type ReportedContext,
} from "../contextBreakdown.ts";
import {
  fields,
  nested,
  textAt,
  numberAt,
  bytesAt,
  type Fields,
} from "../Drivers/antigravityProto.ts";
import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

const kinds: readonly Kind[] = [
  "other",
  "system_prompt",
  "tools",
  "rules",
  "mcp_tools",
  "skills",
  "subagents",
  "messages",
  "memory",
  "plugins",
];
const cache = new Map<string, { fingerprint: string; raw: Result | null }>();
const stepLabels = new Map([
  ["CHECKPOINT", "Checkpoints"],
  ["PLANNER_RESPONSE", "Assistant responses"],
  ["GENERIC", "Tool results & user messages"],
  ["SYSTEM_MESSAGE", "System messages"],
  ["USER_INPUT", "Tool results & user messages"],
  ["TOOL_RESULT", "Tool results & user messages"],
]);

function* messages(parent: Fields, key: number) {
  for (const value of parent.get(key) ?? []) {
    if (value instanceof Uint8Array) yield value;
  }
}

function nativeCategories(breakdown: Fields, groups: ContextCategories) {
  for (const bytes of messages(breakdown, 1)) {
    const category = fields(bytes);
    const kind = kinds[numberAt(category, 2)] ?? "other";
    const isStatic = kind !== "messages" && numberAt(category, 3) === 1;
    const tokens = numberAt(category, 4);
    const items = Array.from(messages(category, 5), (data) => {
      const item = fields(data);
      return { name: textAt(item, 1), tokens: numberAt(item, 3) };
    }).filter((item) => item.tokens > 0);
    const sum = items.reduce((a, b) => a + b.tokens, 0);
    const counts =
      sum > tokens
        ? allocateTokens(
            items.map((i) => i.tokens),
            tokens,
          )
        : items.map((i) => i.tokens);
    for (const [i, item] of items.entries()) {
      const target = kind === "tools" && item.name.startsWith("mcp_") ? "mcp_tools" : kind;
      const name =
        kind === "messages"
          ? (stepLabels.get(item.name.replace(/^\d+:\s*/, "")) ?? "Other steps")
          : item.name;
      groups.add(target, counts[i]!, name, isStatic);
    }
    groups.add(kind, tokens - sum, items.length ? "Other" : undefined, isStatic);
  }
}

function estimatedCategories(gen: Fields, groups: ContextCategories) {
  for (const bytes of messages(gen, 16)) {
    const section = fields(bytes);
    const kind = kinds[numberAt(section, 6)] ?? "other";
    groups.add(kind, estimateTokens(textAt(section, 2)), textAt(section, 1));
  }
  for (const bytes of messages(gen, 8)) {
    const name = textAt(fields(bytes), 1);
    groups.add(name.startsWith("mcp_") ? "mcp_tools" : "tools", Math.ceil(bytes.length / 4), name);
  }
  for (const bytes of messages(gen, 2)) {
    const entry = fields(bytes);
    groups.add("messages", numberAt(entry, 4), textAt(entry, 2) || "Messages");
  }
}

function parse(bytes: Uint8Array): Result | null {
  const gen = nested(fields(bytes), 1);
  const budget = nested(nested(gen, 9), 10);
  const breakdown = bytesAt(budget, 3);
  const groups = new ContextCategories();
  if (breakdown) nativeCategories(fields(breakdown), groups);
  else estimatedCategories(gen, groups);
  const categories = groups.categories();
  const estimatedTotal = numberAt(budget, 1);
  if (!categories.length && estimatedTotal > 0) {
    categories.push({
      kind: "other",
      label: "Other",
      isStatic: false,
      tokens: estimatedTotal,
      items: [],
    });
  }
  if (!categories.length) return null;
  const usage = nested(gen, 4);
  const apiTokens = [2, 4, 5, 3].reduce((sum, key) => sum + numberAt(usage, key), 0);
  const totalCategoryTokens = categories.reduce((sum, c) => sum + c.tokens, 0);
  return {
    status: "available",
    source: breakdown ? "native" : "estimated",
    provider: ProviderDriverKind.make("antigravity"),
    model: textAt(gen, 21) || textAt(gen, 19) || null,
    usedTokens: apiTokens || totalCategoryTokens,
    autoCompactThreshold: numberAt(budget, 4) || null,
    totalCategoryTokens,
    categories,
  };
}

async function locate(profile: string, sessionId: string, fallback: readonly string[]) {
  const file = sessionId + ".db";
  const root = await antigravityProfileRoot(profile);
  const primary =
    root &&
    (await antigravityManagedPath(root, ["antigravity-acp", "conversations", file], "file"));
  if (primary) return primary;
  for (const directory of fallback) {
    const base = await antigravityProfileRoot(directory);
    const candidate = base && (await antigravityManagedPath(base, [file], "file"));
    if (candidate) return candidate;
  }
  return null;
}

export async function readAntigravityContextBreakdown(
  input: ReportedContext & {
    profileDirectory: string;
    sessionId: string;
    fallbackConversationDirs?: readonly string[];
  },
): Promise<Result | null> {
  if (!/^[\w-]+$/.test(input.sessionId)) return null;
  const file = await locate(
    input.profileDirectory,
    input.sessionId,
    input.fallbackConversationDirs ?? [],
  );
  if (!file) return null;
  const wal = await NodeFSP.lstat(file.path + "-wal").catch(() => null);
  if (wal && !wal.isFile()) return null;
  const version = fingerprint(file.info) + "/" + (wal ? fingerprint(wal) : "");
  let entry = cache.get(file.path);
  if (entry?.fingerprint !== version) {
    let db: NodeSqlite.DatabaseSync | undefined;
    try {
      db = new NodeSqlite.DatabaseSync(file.path, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 100");
      const table = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gen_metadata'")
        .get();
      const row =
        table &&
        db
          .prepare(
            "SELECT idx, data FROM gen_metadata WHERE length(data) <= ? ORDER BY idx DESC LIMIT 1",
          )
          .get(16 * 1024 * 1024);
      entry = {
        fingerprint: version,
        raw: row?.data instanceof Uint8Array ? parse(row.data) : null,
      };
      cacheEntry(cache, file.path, entry);
    } catch {
      return null;
    } finally {
      db?.close();
    }
  }
  if (!entry.raw) return null;
  const limit = entry.raw.autoCompactThreshold;
  const max = input.reportedMaxTokens;
  return {
    ...calibratedBreakdown(entry.raw, {
      reportedUsedTokens:
        input.reportedUsedTokens && input.reportedUsedTokens > 0 ? input.reportedUsedTokens : null,
      reportedMaxTokens: max ?? limit ?? null,
    }),
    autoCompactThreshold: limit && (max == null || limit < max) ? limit : null,
  };
}

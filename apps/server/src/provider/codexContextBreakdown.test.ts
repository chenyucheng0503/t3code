// oxlint-disable effecttsgo/node-builtin-import -- fixtures isolate native rollout files.
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";

import { expect, it } from "vite-plus/test";
import { readCodexContextBreakdown } from "./codexContextBreakdown.ts";

const message = (role: string, text: string) => ({
  type: "message",
  role,
  content: [{ type: "input_text", text }],
});
const response = (payload: unknown) => ({ type: "response_item", payload });
it("counts the replacement window, deduplicates base instructions and tool namespaces, and ignores encrypted text", async ({
  onTestFinished,
}) => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "codex-context-"));
  onTestFinished(() => NodeFS.rmSync(home, { recursive: true, force: true }));
  const dir = NodePath.join(home, "sessions", "2026", "12", "03");
  NodeFS.mkdirSync(dir, { recursive: true });
  const input = { sharedHomePath: home, sessionId: "abc-123" };
  expect(await readCodexContextBreakdown(input)).toBeNull();
  const path = NodePath.join(dir, "rollout-date-abc-123.jsonl");
  const base = "Base instructions.";
  const tools = {
    type: "additional_tools",
    tools: [
      { type: "namespace", name: "functions" },
      { type: "namespace", name: "mcp__git" },
    ],
  };
  const rows = [
    { type: "session_meta", payload: { base_instructions: { text: base } } },
    response(message("user", "discarded".repeat(1000))),
    {
      type: "compacted",
      payload: {
        replacement_history: [
          message("developer", base),
          message("developer", "<permissions instructions>"),
          message("developer", "## Memory\n以前的经验"),
          message("user", "# AGENTS.md\nRules"),
          message("user", "<skill><name>deploy</name></skill>"),
          { type: "compaction", encrypted_content: "X".repeat(10000) },
          tools,
        ],
      },
    },
    response(tools),
    response(message("user", "中文字符")),
    response(message("assistant", "abcdefgh")),
    response({
      type: "reasoning",
      summary: [{ text: "done" }],
      encrypted_content: "X".repeat(10000),
    }),
    response({ type: "function_call_output", output: "test" }),
    { type: "turn_context", payload: { model: "gpt-test" } },
  ];
  NodeFS.writeFileSync(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const raw = await readCodexContextBreakdown(input);
  expect(raw).toMatchObject({ source: "estimated", model: "gpt-test" });
  const category = (kind: string) => raw!.categories.find((c) => c.kind === kind)?.items;
  expect(category("system_prompt")).toEqual([
    { name: "Permissions", tokens: 7 },
    { name: "Base instructions", tokens: 5 },
  ]);
  expect(category("messages")).toEqual([
    { name: "Compacted history", tokens: 128 },
    { name: "User messages", tokens: 3 },
    { name: "Assistant messages", tokens: 2 },
    { name: "Reasoning", tokens: 1 },
    { name: "Tool results", tokens: 1 },
  ]);
  expect(category("tools")).toEqual([
    { name: "functions", tokens: Math.ceil(JSON.stringify(tools.tools[0]).length / 4) },
  ]);
  expect(category("mcp_tools")?.[0]?.name).toBe("git");
  expect(category("memory")?.[0]?.name).toBe("Memory");
  expect(category("rules")?.[0]?.name).toBe("AGENTS.md");
  expect(category("skills")?.[0]?.name).toBe("deploy");
  NodeFS.appendFileSync(
    path,
    JSON.stringify({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { last_token_usage: { total_tokens: 123 }, model_context_window: 90000 },
      },
    }) + "\n",
  );
  const calibrated = await readCodexContextBreakdown(input);
  expect(calibrated).toMatchObject({ usedTokens: 123, maxTokens: 90000, totalCategoryTokens: 123 });
  expect(calibrated?.categories.reduce((sum, c) => sum + c.tokens, 0)).toBe(123);
  for (const c of calibrated!.categories)
    expect(c.items.reduce((sum, i) => sum + i.tokens, 0)).toBe(c.tokens);
  const archive = NodePath.join(home, "archived_sessions");
  NodeFS.mkdirSync(archive);
  NodeFS.renameSync(path, NodePath.join(archive, "archived_abc-123.jsonl"));
  expect(
    await readCodexContextBreakdown({ ...input, reportedUsedTokens: 72, reportedMaxTokens: 1234 }),
  ).toMatchObject({ usedTokens: 72, totalCategoryTokens: 72, maxTokens: 1234 });
  expect(await readCodexContextBreakdown({ ...input, sessionId: "../abc-123" })).toBeNull();
});

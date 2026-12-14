// oxlint-disable effecttsgo/node-builtin-import -- fixtures isolate native session files.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";

import { expect, it, vi } from "vite-plus/test";
import { readAntigravityContextBreakdown } from "./AntigravityContextBreakdown.ts";
import {
  seedGeneration,
  nativeGeneration,
  legacyGeneration,
} from "./AntigravityContextBreakdown.testkit.ts";

it("splits MCP declarations, groups steps, and recalibrates cached metadata against each report", async ({
  onTestFinished,
}) => {
  const profile = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-context-"));
  onTestFinished(() => NodeFS.rmSync(profile, { recursive: true, force: true }));
  const dir = NodePath.join(profile, "antigravity-acp", "conversations");
  seedGeneration(dir, "thread", nativeGeneration);
  const input = { profileDirectory: profile, sessionId: "thread", reportedMaxTokens: 1048576 };
  const native = await readAntigravityContextBreakdown(input);
  expect(native).toMatchObject({
    source: "native",
    model: "Gemini Neon",
    autoCompactThreshold: 512000,
    usedTokens: 100,
  });
  using prepare = vi.spyOn(NodeSqlite.DatabaseSync.prototype, "prepare");
  const scaled = await readAntigravityContextBreakdown({ ...input, reportedUsedTokens: 81 });
  expect(prepare).not.toHaveBeenCalled();
  expect(scaled?.categories.map((c) => [c.kind, c.tokens])).toEqual([
    ["tools", 18],
    ["mcp_tools", 12],
    ["messages", 51],
  ]);
  expect(scaled?.categories[1]?.items.map((i) => i.name)).toEqual(["mcp__git__status", "git"]);
  expect(scaled?.categories[2]).toMatchObject({ isStatic: false });
  expect(scaled?.categories[2]?.items.map((i) => i.name)).toEqual([
    "Tool results & user messages",
    "Assistant responses",
    "System messages",
    "Checkpoints",
  ]);
  for (const c of scaled!.categories)
    expect(c.items.reduce((sum, i) => sum + i.tokens, 0)).toBe(c.tokens);
  expect(
    await readAntigravityContextBreakdown({ ...input, reportedMaxTokens: null }),
  ).toMatchObject({ maxTokens: 512000, autoCompactThreshold: 512000 });
  expect(
    await readAntigravityContextBreakdown({ ...input, reportedMaxTokens: 512000 }),
  ).toMatchObject({ autoCompactThreshold: null });
  const writer = new NodeSqlite.DatabaseSync(NodePath.join(dir, "thread.db"));
  try {
    writer.exec("PRAGMA journal_mode=WAL");
    writer
      .prepare("INSERT INTO gen_metadata(data) VALUES (?)")
      .run(Uint8Array.from(legacyGeneration));
    const legacy = await readAntigravityContextBreakdown(input);
    expect(legacy).toMatchObject({ source: "estimated", model: "legacy" });
    expect(legacy?.categories.map((c) => [c.kind, c.tokens])).toEqual([
      ["rules", 3],
      ["tools", 2],
      ["mcp_tools", 4],
      ["messages", 7],
    ]);
  } finally {
    writer.close();
  }
});
it("opens a regular imported database only for a literal session ID", async ({
  onTestFinished,
}) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-import-"));
  onTestFinished(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const dir = NodePath.join(root, "imported");
  const input = {
    profileDirectory: NodePath.join(root, "missing"),
    fallbackConversationDirs: [dir],
    sessionId: "imported",
  };
  expect(await readAntigravityContextBreakdown(input)).toBeNull();
  seedGeneration(dir, "imported", nativeGeneration);
  expect((await readAntigravityContextBreakdown(input))?.source).toBe("native");
  NodeFS.symlinkSync(NodePath.join(dir, "imported.db"), NodePath.join(dir, "alias.db"));
  for (const sessionId of ["alias", "../imported/imported", ""])
    expect(await readAntigravityContextBreakdown({ ...input, sessionId })).toBeNull();
});

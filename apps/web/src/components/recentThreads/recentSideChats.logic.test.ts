import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { hasSideChatUnseenCompletion, recentSideChats } from "./recentSideChats.logic";

const parent = makeThreadFixture({ id: ThreadId.make("parent") });
const lineage = {
  rootThreadId: parent.id,
  parentThreadId: parent.id,
  sideChat: true,
  relationshipToParent: "fork" as const,
};
const completedAt = "2026-09-02T00:00:00Z";
const latestRun = {
  status: "completed" as const,
  runId: RunId.make("run"),
  requestedAt: null,
  startedAt: null,
  completedAt,
  assistantMessageId: null,
};
const chat = makeThreadFixture({ lineage, latestRun, runtime: null });

it("resolves the never-visited race and respects authoritative server watermarks", () => {
  const old = "2026-09-01T00:00:00Z";
  expect(hasSideChatUnseenCompletion({ ...chat, lastVisitedAt: null }, completedAt)).toBe(true);
  expect(hasSideChatUnseenCompletion({ ...chat, lastVisitedAt: old }, completedAt)).toBe(true);
  expect(hasSideChatUnseenCompletion(chat, completedAt)).toBe(false);
  expect(hasSideChatUnseenCompletion(chat, old)).toBe(true);
  for (const run of [
    { ...latestRun, status: "cancelled" as const },
    { ...latestRun, status: "interrupted" as const },
    { ...latestRun, completedAt: "invalid" },
    { ...latestRun, completedAt: null },
  ]) {
    expect(hasSideChatUnseenCompletion({ ...chat, latestRun: run, lastVisitedAt: null })).toBe(
      false,
    );
  }
});

it("only admits visible, eligible side chats with a live or unknown parent", () => {
  const skipped = [
    { ...chat, archivedAt: completedAt },
    { ...chat, lineage: { ...lineage, parentThreadId: null } },
    { ...chat, lineage: { ...lineage, workflowStep: true } },
    { ...chat, lineage: { ...lineage, relationshipToParent: "subagent" as const } },
    { ...chat, latestRun: null, runtime: null },
    { ...chat, latestRun: { ...latestRun, status: "cancelled" as const } },
    {
      ...chat,
      handoff: {
        state: "departed" as const,
        handoffId: "move",
        environmentId: parent.environmentId,
        threadId: parent.id,
        label: "Other",
      },
    },
  ];
  const delegated = { ...chat, id: ThreadId.make("delegated") };
  const hidden = { ...chat, id: ThreadId.make("hidden") };
  const visible = [chat, delegated, ...skipped];
  const delegatedKeys = new Set([
    threadKey({ environmentId: delegated.environmentId, threadId: delegated.id }),
  ]);
  const chats = recentSideChats(visible, [...visible, hidden], delegatedKeys, {});
  expect([...chats.keys()]).toEqual([chat]);
  expect(chats.get(chat)?.parentThreadTitle).toBeNull();
  const unusedWithDraft = {
    ...chat,
    id: ThreadId.make("unused-draft"),
    latestRun: null,
    runtime: null,
  };
  const draftKey = `${unusedWithDraft.environmentId}:${unusedWithDraft.id}`;
  expect([
    ...recentSideChats(
      [...visible, unusedWithDraft],
      [...visible, unusedWithDraft, hidden],
      delegatedKeys,
      {},
      new Set([draftKey]),
    ).keys(),
  ]).toEqual([chat, unusedWithDraft]);
  expect(
    recentSideChats(
      visible,
      [...visible, { ...parent, archivedAt: completedAt }],
      delegatedKeys,
      {},
    ).size,
  ).toBe(0);
});

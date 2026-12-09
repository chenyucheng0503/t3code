import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { WorkingDirectory } from "@t3tools/shared/HostProcess";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as Worker from "./PromptSuggestionWorker.ts";

const harness = Effect.fn("test.promptSuggestionWorker")(function* (
  driver: string,
  mode?:
    | "disabled"
    | "pending"
    | "hold"
    | "delegated"
    | "delegatedCompletion"
    | "delegatedCompletionNoHuman"
    | "activeSubagent"
    | "unviewed"
    | "scheduled"
    | "echo"
    | "long",
) {
  const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
  const signals = yield* Queue.unbounded<{ threadId: ThreadId; runId: RunId }>();
  const changes = yield* Queue.unbounded<typeof DEFAULT_SERVER_SETTINGS>();
  const viewerOpened = yield* Queue.unbounded<string>();
  const release = yield* Deferred.make<void>();
  const calls: TextGeneration.NextTurnSuggestionGenerationInput[] = [];
  const prewarmCalls: TextGeneration.NextTurnSuggestionPrewarmInput[] = [];
  const releasedThreads: ThreadId[] = [];
  const subagentRunIdQueries: Array<ReadonlyArray<RunId> | undefined> = [];
  const published: string[] = [];
  const clears: Array<ThreadId | undefined> = [];
  let interrupted = false;
  const threadId = ThreadId.make("interactive-thread");
  const viewed = new Set<string>(mode === "unviewed" ? [] : [threadId]);
  const now = yield* DateTime.now;
  const instanceId = ProviderInstanceId.make("custom-instance");
  const parentRunId = RunId.make("parent-run");
  const run: OrchestrationV2Run = {
    id: RunId.make("completed"),
    threadId,
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "auto" },
    providerThreadId: null,
    userMessageId: MessageId.make("user"),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: null,
    contextHandoffId: null,
  };
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    promptSuggestionsEnabled: mode !== "disabled",
    providerInstances: { [instanceId]: { driver, config: {} } },
  };
  const live = {
    run,
    pending: mode === "pending",
    archivedAt: null as string | null,
    deletedAt: null as string | null,
  };
  const user = {
    attachments: mode === "echo" ? [{ type: "image" }] : [],
    role: "user",
    createdBy: "user",
    text: "跑一遍测试",
  };
  const delegatedWakeup = {
    attachments: [],
    role: "user",
    createdBy: "agent",
    text: "Delegated task completed raw payload",
    delegatedCompletion: {
      parentRunId,
      generation: 1,
      taskIds: ["node:child"],
    },
  };
  const sourceMessage =
    mode === "delegatedCompletion" || mode === "delegatedCompletionNoHuman"
      ? delegatedWakeup
      : mode === "scheduled"
        ? { ...user, createdBy: "agent", scheduledTaskId: "sched-1" }
        : user;
  yield* Worker.start().pipe(
    Effect.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({ exists: (path) => Effect.succeed(path === "/active-worktree") }),
        Layer.mock(EventSink.EventSinkV2)({
          latestSequence: () => Effect.succeed(87),
          stream: (input) => {
            assert.equal(input?.afterSequence, 87);
            return Stream.fromQueue(events);
          },
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: (_id, _fields, filter) => {
            if (filter?.subagentRunIds !== undefined) {
              subagentRunIdQueries.push(filter.subagentRunIds);
            }
            return Effect.succeed({
              thread: {
                worktreePath: mode === "long" ? "/active-worktree" : "/pruned",
                archivedAt: live.archivedAt,
                deletedAt: live.deletedAt,
                lineage: { relationshipToParent: mode === "delegated" ? "subagent" : null },
              },
              runs: [live.run],
              messages: filter?.messageIds
                ? [sourceMessage]
                : filter?.firstHumanMessage
                  ? mode === "delegatedCompletionNoHuman"
                    ? []
                    : [{ ...user, text: "修复发布流程" }]
                  : mode === "long"
                    ? Array.from({ length: 8 }, (_, index) => ({
                        ...user,
                        role: index % 2 ? "assistant" : "user",
                        text: String(index).repeat(1000),
                      }))
                    : mode === "delegatedCompletion"
                      ? [
                          user,
                          { ...user, role: "assistant", text: "已委派子代理排查" },
                          delegatedWakeup,
                          { ...user, role: "assistant", text: "子代理已完成，可以直接合并 PR" },
                        ]
                      : [user, { ...user, role: "assistant", text: "测试通过" }],
              runtimeRequests: live.pending ? [{ status: "pending" }] : [],
              plans: [],
              subagents:
                mode === "activeSubagent"
                  ? [{ status: "running", title: "调研子任务", result: null }]
                  : [{ status: "completed", title: "检查依赖", result: "版本已确认" }],
              checkpoints: [],
              turnItems: [],
            } as never);
          },
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          unsupportedPromptSuggestions: Stream.fromQueue(signals),
          publishPromptSuggestion: ({ text }) =>
            Effect.sync(() => {
              published.push(text);
            }),
          clearPromptSuggestion: (id) =>
            Effect.sync(() => {
              clears.push(id);
            }),
        }),
        Layer.mock(ThreadViewers.ThreadViewers)({
          isViewed: (id) => viewed.has(id),
          viewerOpened: Stream.fromQueue(viewerOpened),
          previewTheme: () => undefined,
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(settings as typeof DEFAULT_SERVER_SETTINGS),
          subscribeChanges: Effect.succeed(Stream.fromQueue(changes)),
        }),
        Layer.mock(TextGeneration.TextGeneration)({
          generateNextTurnSuggestion: (input) =>
            Effect.gen(function* () {
              calls.push(input);
              if (mode === "hold")
                yield* Deferred.await(release).pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      interrupted = true;
                    }),
                  ),
                );
              return { suggestion: mode === "echo" ? user.text : "检查发布结果" };
            }),
          prewarmNextTurnSuggestion: (input) =>
            Effect.sync(() => {
              prewarmCalls.push(input);
            }),
          releaseNextTurnSuggestionThread: (id) =>
            Effect.sync(() => {
              releasedThreads.push(id);
            }),
        }),
      ),
    ),
  );
  const send = (next = run) =>
    Queue.offer(events, {
      sequence: 88,
      commandId: null,
      event: {
        id: EventId.make("event"),
        threadId,
        occurredAt: now,
        type: next.status === "completed" ? "run.updated" : "run.created",
        payload: next,
      },
    });
  const sendThreadEvent = (type: "thread.archived" | "thread.deleted") =>
    Queue.offer(events, {
      sequence: 89,
      commandId: null,
      event: {
        id: EventId.make("event-thread"),
        threadId,
        occurredAt: now,
        type,
        payload: {} as never,
      },
    });
  const openViewer = (id: string = threadId) =>
    Effect.sync(() => {
      viewed.add(id);
    }).pipe(Effect.andThen(Queue.offer(viewerOpened, id)));
  return {
    send,
    sendThreadEvent,
    openViewer,
    viewed,
    settings,
    live,
    calls,
    prewarmCalls,
    releasedThreads,
    subagentRunIdQueries,
    published,
    clears,
    run,
    parentRunId,
    threadId,
    release,
    get interrupted() {
      return interrupted;
    },
    changes,
    signals,
  };
});

it.effect.each(["antigravity", "acpRegistry"])(
  "predicts once with the goal, recent conversation and child result for %s",
  (driver) =>
    Effect.gen(function* () {
      const h = yield* harness(driver);
      h.settings.promptSuggestionInstructions = "Ask about the release.";
      yield* h.send();
      yield* h.send();
      yield* TestClock.adjust(0);
      assert.deepEqual(h.published, ["检查发布结果"]);
      assert.lengthOf(h.calls, 1);
      assert.equal(h.calls[0]?.threadId, h.threadId);
      assert.equal(h.calls[0]?.instructions, "Ask about the release.");
      assert.equal(h.calls[0]?.initialUserMessage, "修复发布流程");
      assert.deepEqual(h.calls[0]?.recentTurns, [
        { role: "user", text: "跑一遍测试" },
        { role: "assistant", text: "测试通过" },
      ]);
      assert.equal(h.calls[0]?.cwd, yield* WorkingDirectory);
      assert.include(h.calls[0]?.contextSummary, "检查依赖: 版本已确认");
    }),
);

it.effect.each(["claudeAgent", "codex"])("respects native silence for %s", (driver) =>
  Effect.gen(function* () {
    const h = yield* harness(driver);
    yield* h.send({ ...h.run, status: "running" });
    yield* h.send();
    yield* TestClock.adjust(0);
    assert.isEmpty(h.prewarmCalls);
    assert.isEmpty(h.calls);
    if (driver === "codex") {
      yield* Queue.offer(h.signals, { threadId: h.threadId, runId: h.run.id });
      yield* TestClock.adjust(0);
      assert.lengthOf(h.calls, 1);
    }
  }),
);

it.effect.each([
  "disabled",
  "pending",
  "delegated",
  "delegatedCompletionNoHuman",
  "activeSubagent",
  "unviewed",
  "scheduled",
] as const)("skips a %s turn", (mode) =>
  Effect.gen(function* () {
    const h = yield* harness("antigravity", mode);
    yield* h.send();
    yield* TestClock.adjust(0);
    assert.isEmpty(h.calls);
  }),
);

it.effect("defers prediction while unviewed and catches up when the thread is opened", () =>
  Effect.gen(function* () {
    const h = yield* harness("antigravity", "unviewed");
    yield* h.send({ ...h.run, status: "running" });
    yield* TestClock.adjust(0);
    assert.isEmpty(h.prewarmCalls);
    yield* h.send();
    yield* TestClock.adjust(0);
    assert.isEmpty(h.calls);
    assert.isEmpty(h.published);
    yield* h.openViewer();
    yield* TestClock.adjust(0);
    assert.lengthOf(h.calls, 1);
    assert.equal(h.calls[0]?.threadId, h.threadId);
    assert.deepEqual(h.published, ["检查发布结果"]);
  }),
);

it.effect("prewarms when a viewed thread starts running or opens mid-run", () =>
  Effect.gen(function* () {
    const h = yield* harness("antigravity", "unviewed");
    yield* h.send({ ...h.run, status: "running" });
    yield* TestClock.adjust(0);
    assert.isEmpty(h.prewarmCalls);
    yield* h.openViewer();
    yield* TestClock.adjust(0);
    assert.lengthOf(h.prewarmCalls, 1);
    assert.equal(h.prewarmCalls[0]?.threadId, h.threadId);
    yield* h.send({ ...h.run, id: RunId.make("second"), ordinal: 2, status: "running" });
    yield* TestClock.adjust(0);
    assert.lengthOf(h.prewarmCalls, 2);
  }),
);

it.effect("releases cached suggestion thread and drops pending catch-up on archive", () =>
  Effect.gen(function* () {
    const h = yield* harness("antigravity", "unviewed");
    yield* h.send();
    yield* TestClock.adjust(0);
    yield* h.sendThreadEvent("thread.archived");
    yield* TestClock.adjust(0);
    assert.deepEqual(h.releasedThreads, [h.threadId]);
    yield* h.openViewer();
    yield* TestClock.adjust(0);
    assert.isEmpty(h.calls);
  }),
);

it.effect(
  "predicts after a delegated completion wake on an interactive thread without leaking raw wake payload",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("antigravity", "delegatedCompletion");
      yield* h.send();
      yield* TestClock.adjust(0);
      assert.deepEqual(h.published, ["检查发布结果"]);
      assert.lengthOf(h.calls, 1);
      assert.deepEqual(h.subagentRunIdQueries, [[h.parentRunId, h.run.id]]);
      assert.equal(h.calls[0]?.initialUserMessage, "修复发布流程");
      assert.deepEqual(h.calls[0]?.recentTurns, [
        { role: "user", text: "跑一遍测试" },
        { role: "assistant", text: "已委派子代理排查" },
        { role: "assistant", text: "子代理已完成，可以直接合并 PR" },
      ]);
      assert.include(h.calls[0]?.contextSummary, "检查依赖: 版本已确认");
    }),
);

it.effect.each(["new run", "settings off"] as const)(
  "interrupts pending prediction on %s and rejects its late result",
  (cause) =>
    Effect.gen(function* () {
      const h = yield* harness("antigravity", "hold");
      yield* h.send();
      yield* TestClock.adjust(0);
      assert.lengthOf(h.calls, 1);
      if (cause === "new run")
        yield* h.send({ ...h.run, id: RunId.make("new"), ordinal: 2, status: "running" });
      else
        yield* Queue.offer(h.changes, {
          ...DEFAULT_SERVER_SETTINGS,
          promptSuggestionsEnabled: false,
        });
      yield* TestClock.adjust(0);
      yield* Deferred.succeed(h.release, undefined);
      yield* TestClock.adjust(0);
      assert.isTrue(h.interrupted);
      assert.deepEqual(h.clears, [cause === "new run" ? h.threadId : undefined]);
      assert.isEmpty(h.published);
    }),
);

it.effect(
  "keeps the six latest messages within the context budget and uses an existing worktree",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("antigravity", "long");
      yield* h.send();
      yield* TestClock.adjust(0);
      const input = h.calls[0]!;
      assert.equal(input.cwd, "/active-worktree");
      assert.deepEqual(
        input.recentTurns.map((message) => message.text[0]),
        ["2", "3", "4", "5", "6", "7"],
      );
      const total =
        (input.initialUserMessage?.length ?? 0) +
        (input.contextSummary?.length ?? 0) +
        input.recentTurns.reduce((size, message) => size + message.text.length, 0);
      assert.isAtMost(total, 4500);
      assert.isAbove(total, 4400);
    }),
);

it.effect("discards a suggestion repeating the text of an attachment prompt", () =>
  Effect.gen(function* () {
    const h = yield* harness("antigravity", "echo");
    yield* h.send();
    yield* TestClock.adjust(0);
    assert.lengthOf(h.calls, 1);
    assert.isEmpty(h.published);
  }),
);

it.effect.each(["disabled", "pending", "archived", "deleted", "newer", "running"] as const)(
  "checks live %s state after generation even before the event arrives",
  (reason) =>
    Effect.gen(function* () {
      const h = yield* harness("antigravity", "hold");
      yield* h.send();
      yield* TestClock.adjust(0);
      assert.lengthOf(h.calls, 1);
      switch (reason) {
        case "disabled":
          h.settings.promptSuggestionsEnabled = false;
          break;
        case "pending":
          h.live.pending = true;
          break;
        case "archived":
          h.live.archivedAt = "now";
          break;
        case "deleted":
          h.live.deletedAt = "now";
          break;
        case "newer":
          h.live.run = { ...h.run, id: RunId.make("later") };
          break;
        case "running":
          h.live.run = { ...h.run, status: "running" };
          break;
      }
      yield* Deferred.succeed(h.release, undefined);
      yield* TestClock.adjust(0);
      assert.isEmpty(h.published);
    }),
);

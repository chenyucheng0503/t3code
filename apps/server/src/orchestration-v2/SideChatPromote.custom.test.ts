import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { sideChatPromotionBlocker } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import { shellStreamItemFromThreadShell } from "./ShellStream.ts";
import { applyToProjection } from "./ProjectionStore.ts";
import { projectDomainEventForWire, projectThreadProjectionForWire } from "./WireProjection.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const promotionLayer = (() => {
  const driver = ProviderDriverKind.make("codex");
  const instanceId = ProviderInstanceId.make(driver);
  const modelSelection = { instanceId, model: "test-model" };
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("Execution is paused after dispatch for handoff inspection"),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: `fork-boundary-${driver}` },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  );

  return { driver, instanceId, modelSelection, layer };
})();

const writeParentRun = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runId = RunId.make("parent-only");
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const { driver, instanceId, modelSelection } = promotionLayer;
    const messageId = MessageId.make(`${runId}:message`);
    const providerThreadId = ProviderThreadId.make(`${runId}:provider-thread`);
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${runId}:provider-thread`),
          type: "provider-thread.updated" as const,
          threadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: {
              driver,
              nativeId: `${runId}:native`,
              strength: "strong" as const,
            },
            nativeConversationHeadRef: null,
            status: "idle" as const,
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`${runId}:created`),
          type: "run.created",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: messageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: CheckpointId.make(`${runId}:checkpoint`),
            contextHandoffId: null,
          },
        },
        {
          id: EventId.make(`${runId}:item`),
          type: "turn-item.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${runId}:item`),
            threadId,
            runId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 100,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId,
            text: "Parent only",
            attachments: [],
          },
        },
      ],
    });
  });

const createParent = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("side-chat-project"),
      title: "Side chat parent",
      modelSelection: promotionLayer.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const forkSideChat = (commandId: string, sourceThreadId: ThreadId, targetThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make(commandId),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });
  });

const askSideChat = (threadId: ThreadId, commandId: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(commandId),
      threadId,
      messageId: MessageId.make(commandId),
      text: "What is the main thread doing?",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
  });

it.effect.each([false, true])(
  "promotion preserves the side chat and serializes parent deletion (concurrent=%s)",
  (concurrent) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const parent = ThreadId.make("promote-parent");
      const child = ThreadId.make("promote-child");
      const promote = (threadId: ThreadId, id: string) =>
        orchestrator.dispatch({
          type: "thread.side-chat.promote",
          threadId,
          commandId: CommandId.make(id),
        });
      const now = yield* DateTime.now;
      yield* createParent(parent);
      yield* writeParentRun(parent);
      yield* forkSideChat("fork", parent, child);
      const subagent = ThreadId.make("subagent");
      yield* createParent(subagent);
      const agent = (yield* orchestrator.getThreadProjection(subagent)).thread;
      yield* sink.write({
        events: [
          {
            id: EventId.make("subagent-lineage"),
            type: "thread.metadata-updated",
            threadId: subagent,
            occurredAt: now,
            payload: {
              ...agent,
              lineage: {
                parentThreadId: parent,
                rootThreadId: parent,
                relationshipToParent: "subagent",
              },
            },
          },
        ],
      });
      assert.include(
        String((yield* promote(subagent, "agent").pipe(Effect.flip)).cause),
        "Only side chats",
      );
      assert.include(
        String((yield* promote(parent, "ordinary").pipe(Effect.flip)).cause),
        "Only side chats",
      );
      assert.include(
        String((yield* promote(child, "empty").pipe(Effect.flip)).cause),
        "Send a message",
      );
      yield* askSideChat(child, "first-message");
      assert.include(
        String((yield* promote(child, "active").pipe(Effect.flip)).cause),
        "run to finish",
      );
      const started = yield* orchestrator.getThreadProjection(child);
      const run = started.runs[0]!;
      const handoff = started.contextHandoffs[0]!;
      const setRun = (status: "waiting" | "completed") =>
        sink.write({
          events: [
            {
              id: EventId.make(status),
              type: "run.updated",
              threadId: child,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status },
            },
          ],
        });
      yield* setRun("waiting");
      assert.include(
        String((yield* promote(child, "checkpoint").pipe(Effect.flip)).cause),
        "run to finish",
      );
      yield* setRun("completed");
      assert.include(
        String((yield* promote(child, "handoff").pipe(Effect.flip)).cause),
        "context to be delivered",
      );
      const undeliveredWindow = yield* orchestrator.getThreadSnapshotWindow(child, {
        rowLimit: 20,
      });
      assert.equal(
        sideChatPromotionBlocker(
          projectThreadProjectionForWire(undeliveredWindow.projection),
          child,
        ),
        "handoff",
      );
      const deliveryEvent = {
        id: EventId.make("delivery"),
        type: "context-handoff.updated" as const,
        threadId: child,
        occurredAt: now,
        payload: {
          ...handoff,
          delivery: {
            status: "inline" as const,
            nativeThreadId: "native",
            itemIds: [],
            omittedItemIds: [],
          },
        },
      };
      yield* sink.write({
        events: [deliveryEvent],
      });
      assert.include(
        String((yield* promote(child, "transfer").pipe(Effect.flip)).cause),
        "context to be delivered",
      );
      const consumeEvent = {
        id: EventId.make("consume"),
        type: "context-transfer.updated" as const,
        threadId: child,
        occurredAt: now,
        payload: { ...started.contextTransfers[0]!, status: "consumed" as const },
      };
      yield* sink.write({
        events: [consumeEvent],
      });
      const before = yield* orchestrator.getThreadProjection(child);
      const readyWindow = yield* orchestrator.getThreadSnapshotWindow(child, { rowLimit: 20 });
      assert.isNull(sideChatPromotionBlocker(projectThreadProjectionForWire(before), child));
      assert.isNull(
        sideChatPromotionBlocker(projectThreadProjectionForWire(readyWindow.projection), child),
      );
      const streamedWireProjection = applyToProjection(
        applyToProjection(
          projectThreadProjectionForWire(undeliveredWindow.projection),
          projectDomainEventForWire(deliveryEvent),
        ),
        projectDomainEventForWire(consumeEvent),
      );
      assert.isNull(sideChatPromotionBlocker(streamedWireProjection, child));
      const page = () => orchestrator.getTimelinePage(child, { view: "messages", limit: 10 });
      const beforePage = yield* page();
      const remove = orchestrator.dispatch({
        type: "thread.delete",
        threadId: parent,
        commandId: CommandId.make("delete"),
      });
      if (concurrent) {
        const [result] = yield* Effect.all([promote(child, "race").pipe(Effect.result), remove], {
          concurrency: "unbounded",
        });
        const after = yield* orchestrator.getThreadProjection(child);
        assert.equal(after.thread.deletedAt === null, result._tag === "Success");
        assert.equal(after.thread.lineage.sideChat === true, result._tag === "Failure");
        return;
      }
      const promoted = yield* promote(child, "promote");
      assert.deepEqual(
        promoted.storedEvents.map(({ event }) => event.type),
        ["thread.metadata-updated"],
      );
      const after = yield* orchestrator.getThreadProjection(child);
      assert.deepEqual(after.thread, {
        ...before.thread,
        updatedAt: after.thread.updatedAt,
        lineage: { ...before.thread.lineage, sideChat: false, sideChatOrigin: true },
      });
      assert.deepEqual(
        applyToProjection(before, promoted.storedEvents[0]!.event).thread,
        after.thread,
      );
      assert.deepEqual(after.providerThreads, before.providerThreads);
      const update = shellStreamItemFromThreadShell({
        stored: promoted.storedEvents[0]!,
        shell: yield* orchestrator.getThreadShell(child),
      });
      assert.equal(update.kind, "thread.updated");
      if (update.kind === "thread.updated")
        assert.deepEqual(update.thread.lineage, after.thread.lineage);
      assert.deepEqual((yield* page()).items, beforePage.items);
      assert.deepEqual(after.messages, before.messages);
      assert.deepEqual(after.visibleTurnItems, before.visibleTurnItems);
      assert.isEmpty((yield* promote(child, "retry")).storedEvents);
      yield* orchestrator.dispatch({
        type: "thread.archive",
        threadId: parent,
        commandId: CommandId.make("archive"),
      });
      assert.isNull((yield* orchestrator.getThreadProjection(child)).thread.archivedAt);
      yield* remove;
      assert.isNull((yield* orchestrator.getThreadProjection(child)).thread.deletedAt);
    }).pipe(Effect.provide(promotionLayer.layer)),
);

const runHeadFork = (
  headFork:
    | "supported"
    | "unsupported"
    | "advanced"
    | "busy"
    | "rolled_back"
    | "side_chat"
    | "race",
) => {
  const driver = ProviderDriverKind.make("claudeAgent");
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const modelSelection = { instanceId, model: "test-model" };
  const started = Deferred.makeUnsafe<ProviderAdapter.ProviderAdapterTurnInput>();
  const forkEntered = Deferred.makeUnsafe<void>();
  const releaseFork = Deferred.makeUnsafe<void>();
  const forkCapabilities = (canForkThread: boolean) => ({
    ...ClaudeProviderCapabilities,
    threads: { ...ClaudeProviderCapabilities.threads, canForkThread, canForkFromTurn: false },
  });
  const sourceSessionId = ProviderSessionId.make("fork-head-source-session");
  let forkCalls = 0;
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(forkCapabilities(false)),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd: "/tmp/fork-missing-native-source",
            model: modelSelection.model,
            capabilities: forkCapabilities(headFork !== "unsupported"),
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.never,
          ensureThread: ({ threadId, existingProviderThread, forceNewNativeThread }) => {
            if (headFork === "race") assert.isTrue(forceNewNativeThread);
            return Effect.succeed({
              ...existingProviderThread!,
              appThreadId: threadId,
              nativeThreadRef: { driver, nativeId: "native-fresh-fork", strength: "strong" },
              status: "idle",
              updatedAt: now,
            });
          },
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) => Deferred.succeed(started, turn).pipe(Effect.asVoid),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: ({ sourceProviderThread, targetThreadId }) => {
            forkCalls++;
            return (
              headFork === "race"
                ? Deferred.succeed(forkEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseFork)),
                  )
                : Effect.void
            ).pipe(
              Effect.as({
                ...sourceProviderThread,
                appThreadId: targetThreadId,
                nativeThreadRef: { driver, nativeId: "native-forked", strength: "strong" },
                updatedAt: now,
              }),
            );
          },
        } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
      }),
  };
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const now = yield* DateTime.now;
    const sourceThreadId = ThreadId.make("fork-missing-source");
    const targetThreadId = ThreadId.make("fork-missing-target");
    const providerThreadId = ProviderThreadId.make("fork-missing-native-thread");
    const sourceRunId = RunId.make("fork-missing-source-run");
    const userMessageId = MessageId.make("fork-missing-source-message");

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("fork-missing-create-source"),
      threadId: sourceThreadId,
      projectId: ProjectId.make("fork-missing-project"),
      title: "Fork missing source",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("fork-head-session"),
          type: "provider-session.attached" as const,
          threadId: sourceThreadId,
          occurredAt: now,
          payload: {
            id: sourceSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready" as const,
            cwd: "/tmp/fork-missing-native-source",
            model: modelSelection.model,
            capabilities: forkCapabilities(true),
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
        },
        {
          id: EventId.make("fork-missing-provider-thread"),
          type: "provider-thread.updated",
          threadId: sourceThreadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: sourceSessionId,
            appThreadId: sourceThreadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId: "native-deleted-source", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("fork-missing-source-run"),
          type: "run.created",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: sourceRunId,
            threadId: sourceThreadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: headFork === "side_chat" ? CheckpointId.make("fork-head-stable") : null,
            contextHandoffId: null,
          },
        },
        {
          id: EventId.make("fork-missing-user-item"),
          type: "turn-item.updated",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("fork-missing-user-item"),
            threadId: sourceThreadId,
            runId: sourceRunId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId: userMessageId,
            text: "FORKED_SOURCE_MARKER",
            attachments: [],
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork-missing-fork"),
      ...(headFork === "side_chat" ? { sideChat: true } : {}),
      sourceThreadId,
      targetThreadId,
      sourcePoint:
        headFork === "side_chat" ? { type: "latest_stable" } : { type: "run", runId: sourceRunId },
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("fork-missing-continue"),
      threadId: targetThreadId,
      messageId: MessageId.make("fork-missing-continue"),
      text: "Continue the fork",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const source = yield* orchestrator.getThreadProjection(sourceThreadId);
    assert.equal(
      source.providerSessions.find((session) => session.id === sourceSessionId)?.capabilities
        .threads.canForkThread,
      true,
    );
    assert.equal(source.providerThreads[0]?.providerSessionId, sourceSessionId);
    const target = yield* orchestrator.getThreadProjection(targetThreadId);
    assert.equal(target.providerThreads[0]?.forkedFrom?.providerThreadId, providerThreadId);
    const racedDrain =
      headFork === "race" ? yield* worker.drain().pipe(Effect.forkChild) : undefined;
    if (racedDrain) yield* Deferred.await(forkEntered);
    if (
      headFork === "race" ||
      headFork === "advanced" ||
      headFork === "busy" ||
      headFork === "rolled_back"
    ) {
      const parent = yield* orchestrator.getThreadProjection(sourceThreadId);
      const source = parent.runs[0]!;
      const parentItem = parent.turnItems.find((item) => item.type === "user_message")!;
      const later = RunId.make("fork-head-later");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("fork-head-later-event"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: later,
            occurredAt: now,
            payload: {
              ...source,
              id: later,
              ordinal: 2,
              status:
                headFork === "advanced" || headFork === "race"
                  ? "completed"
                  : headFork === "busy"
                    ? "waiting"
                    : "rolled_back",
            },
          },
          ...(headFork === "race"
            ? [
                {
                  id: EventId.make("raced-parent-item"),
                  type: "turn-item.updated" as const,
                  threadId: sourceThreadId,
                  runId: later,
                  occurredAt: now,
                  payload: {
                    ...parentItem,
                    id: TurnItemId.make("raced-parent-item"),
                    runId: later,
                    ordinal: 2,
                    messageId: MessageId.make("raced-parent-message"),
                    text: "AFTER_FORK_MARKER",
                  },
                },
              ]
            : []),
        ],
      });
    }
    if (racedDrain) {
      yield* Deferred.succeed(releaseFork, undefined);
      yield* Fiber.join(racedDrain);
    }
    yield* worker.drain();

    const projection = yield* orchestrator.getThreadProjection(targetThreadId);
    assert.deepEqual(
      projection.turnItems.flatMap((item) => (item.type === "error" ? [item.title] : [])),
      [],
    );
    assert.equal(projection.runs[0]?.status, "running");
    return { projection, turn: yield* Deferred.await(started), forkCalls };
  }).pipe(
    Effect.provide(
      ProviderReplayHarness.layerWithRegistry(
        { name: "fork-missing-native-source" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { runEffectWorker: false },
      ),
    ),
  );
};

it.effect.each([
  "supported",
  "unsupported",
  "advanced",
  "busy",
  "rolled_back",
  "side_chat",
] as const)(
  "rechecks a negotiated head-only fork at execution when the source or target is %s",
  (scenario) =>
    Effect.gen(function* () {
      const { projection, forkCalls, turn } = yield* runHeadFork(scenario);
      const native =
        scenario === "supported" || scenario === "rolled_back" || scenario === "side_chat";
      assert.equal(forkCalls, native ? 1 : 0);
      assert.equal(
        projection.contextTransfers[0]?.resolution?.strategy,
        native ? "native_fork" : "portable_context",
      );
      if (scenario === "side_chat")
        assert.include(JSON.stringify(turn), "You are in a side chat beside the main thread.");
      if (!native) assert.include(JSON.stringify(turn), "FORKED_SOURCE_MARKER");
    }),
);

it.effect("discards a head-only native fork when the parent completes a run during the RPC", () =>
  Effect.gen(function* () {
    const { projection, forkCalls, turn } = yield* runHeadFork("race");
    assert.equal(forkCalls, 1);
    assert.equal(projection.providerThreads[0]?.nativeThreadRef?.nativeId, "native-fresh-fork");
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
    assert.include(JSON.stringify(turn), "FORKED_SOURCE_MARKER");
    assert.notInclude(JSON.stringify(turn), "AFTER_FORK_MARKER");
  }),
);

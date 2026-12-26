import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

it.effect.each(["accepted", "completed", "unaccepted", "snoozed", "stopped"] as const)(
  "recovers a %s user turn across clean shutdown and startup",
  (state) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("restart-user-turn");
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test-model" };
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const finish = yield* Deferred.make<void>();
      const adapter = makeCapturingCodexAdapter(captured, {
        modelSelection,
        response: "done",
        holdTurn: Deferred.await(finish),
      });
      const layer = ProviderReplayHarness.layerWithRegistry(
        { name: "restart-user-turn" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { runEffectWorker: false, continueThreadsAfterServerUpdate: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project"),
          title: "Restart",
          modelSelection,
          createdBy: "user",
          creationSource: "web",
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send"),
          threadId,
          messageId: MessageId.make("message"),
          text: "Review",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
        const source = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const accepted = state === "accepted" || state === "completed";
        if (accepted) {
          yield* worker.drain();
          yield* orchestrator.streamStoredEventsFrom({ threadId }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            ),
            Stream.take(1),
            Stream.runDrain,
          );
        }
        if (state === "snoozed")
          yield* orchestrator.dispatch({
            type: "thread.snooze",
            threadId,
            commandId: CommandId.make("snooze"),
            snoozedUntil: "2099-01-01T00:00:00.000Z",
          });
        if (state === "stopped")
          yield* orchestrator.dispatch({
            type: "thread.stop",
            threadId,
            commandId: CommandId.make("stop"),
          });
        yield* recovery.prepareForShutdown;
        const prepared = yield* outbox.listByCommandId(
          CommandId.make(`command:restart-prepare:${source.id}`),
        );
        assert.deepEqual(
          prepared.map((row) => row.request),
          accepted
            ? [{ type: "provider-runtime.continue", sourceRunId: source.id, processLossCount: 0 }]
            : [],
        );
        if (state === "completed") {
          yield* Deferred.succeed(finish, undefined);
          yield* orchestrator.streamStoredEventsFrom({ threadId }).pipe(
            Stream.filter(
              ({ event }) => event.type === "run.updated" && event.payload.status === "completed",
            ),
            Stream.take(1),
            Stream.runDrain,
          );
        }
        yield* recovery.reconcile("shutdown");
        const resends = outbox.listByCommandId(
          CommandId.make(`command:restart-resend:${source.id}`),
        );
        assert.deepEqual(
          (yield* resends).map((row) => row.status),
          state === "unaccepted" ? ["pending"] : [],
        );
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        assert.deepEqual(
          (yield* resends).filter((row) => row.status === "pending").map((row) => row.request),
          state === "unaccepted" ? [{ type: "provider-turn.start", runId: source.id }] : [],
        );
        yield* Deferred.succeed(finish, undefined);
        yield* worker.drain();
        assert.lengthOf(
          yield* Ref.get(captured),
          state === "accepted" ? 2 : state === "completed" || state === "unaccepted" ? 1 : 0,
        );
      }).pipe(Effect.provide(layer), Effect.ensuring(Deferred.succeed(finish, undefined)));
    }),
);

import { assert, it } from "@effect/vitest";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/adapter";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import { CodexAppServerRequestError } from "effect-codex-app-server/errors";
import { Provider, Story, Thread } from "../../testkit/story/Story.ts";

it.effect.each([undefined, "broken"] as const)(
  "persists provider thread disposition %s after input rejection",
  (threadDisposition) => {
    const threadId = Thread.ref("rejected-turn");
    const rejection = "goal objective must be at most 4000 characters";
    return Story.make({ name: "provider-disposition" })(
      Story.when(Thread.create(threadId)),
      Story.when(Thread.send(threadId, "set a long goal")),
      Story.call(Provider.startTurn, { threadId }),
      Story.fail(
        Provider.startTurn,
        (call) =>
          new ProviderAdapter.ProviderAdapterTurnStartError({
            driver: call.driver,
            threadId,
            providerThreadId: call.providerThreadId,
            runId: call.runId,
            threadDisposition,
            cause: new CodexAppServerRequestError({
              code: -32600,
              errorMessage: rejection,
              method: "thread/goal/set",
            }),
          }),
      ),
      Story.runs(threadId, ["failed"]),
      Story.projection(threadId, (p) => {
        assert.equal(
          p.providerThreads[0]?.status,
          threadDisposition === "broken" ? "error" : "idle",
        );
        assert.include(
          p.turnItems.find((item) => item.type === "error")?.failure.message ?? "",
          rejection,
        );
      }),
    );
  },
);

it.effect("restores only the promoted side chat's kept history after an ACP rollback", () => {
  const parent = Thread.ref("rollback-parent");
  const side = Thread.ref("rollback-side");
  const story = Story.make({
    name: "promoted-rollback",
    providers: { acp: { driver: "acp", capabilities: AcpProviderCapabilities } },
  });
  let original: OrchestrationV2ProviderThread;
  return story(
    Story.runningTurn(parent, "My home town is Oslo"),
    Story.emit(Provider.turnCompleted(parent)),
    Story.when(Thread.fork(parent, side, { sideChat: true })),
    Story.when(Thread.send(side, "Start a side conversation.")),
    Story.turnStarts(side),
    Story.emit(Provider.turnCompleted(side)),
    Story.when({
      _tag: "CommandBuilder",
      threadId: side,
      label: "promote",
      build: (ctx, threadId) =>
        Effect.succeed({
          type: "thread.side-chat.promote",
          commandId: ctx.nextCommandId("promote"),
          threadId,
        }),
    }),
    Story.when(Thread.send(side, "My favourite colour is teal")),
    Story.turnStarts(side),
    Story.emit(Provider.turnCompleted(side)),
    Story.when(Thread.send(side, "My favourite animal is an otter")),
    Story.turnStarts(side),
    Story.emit(Provider.turnCompleted(side)),
    Story.projection(side, (p) => {
      original = p.providerThreads[0]!;
    }),
    Story.when(Thread.rollback(side, 2, { restoreFiles: false })),
    Story.call(Provider.rollbackThread, { threadId: side }),
    {
      _tag: "Answer",
      op: Provider.rollbackThread,
      summary: "replace native session",
      answer: (calls) =>
        calls.answer(Provider.rollbackThread, () =>
          Exit.succeed({
            providerThread: {
              ...original,
              nativeThreadRef: { ...original.nativeThreadRef!, nativeId: "replacement" },
            },
            messages: [],
            runtimeRequests: [],
          }),
        ),
    },
    Story.runs(side, ["completed", "completed", "rolled_back"]),
    Story.when(Thread.send(side, "What did I say first?")),
    Story.turnStarts(side, /^(?![\s\S]*(?:Oslo|otter))[\s\S]*favourite colour is teal/),
    Story.emit(Provider.turnCompleted(side)),
  );
});

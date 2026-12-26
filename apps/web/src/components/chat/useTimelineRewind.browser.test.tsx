import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { useRouterState } from "@tanstack/react-router";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { threadEnvironment } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import { useTimelineRewind } from "./useTimelineRewind";

const mocks = vi.hoisted(() => ({
  waitForThreadShell: vi.fn<(threadRef: ScopedThreadRef) => Promise<boolean>>(),
  interruptTurn: vi.fn<() => Promise<{ _tag: "Success" }>>(),
  withdrawSteer: vi.fn<() => Promise<{ _tag: "Success" }>>(),
  readLocalApi: vi.fn<() => unknown>(() => ({})),
  readEnvironmentScope: vi.fn<(_envId: EnvironmentId | null, scope: string) => boolean>(() => true),
}));

vi.mock("../../localApi", () => ({
  readLocalApi: () => mocks.readLocalApi(),
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: ((envId: EnvironmentId | null, scope: string) =>
    mocks.readEnvironmentScope(envId, scope)) as never,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  waitForThreadShell: mocks.waitForThreadShell,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success" }),
}));

vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: (command: unknown) => {
    if (command === threadEnvironment.interruptTurn) return () => mocks.interruptTurn();
    if (command === threadEnvironment.withdrawSteer) return () => mocks.withdrawSteer();
    return async () => ({ _tag: "Success" as const });
  },
}));

const environmentId = EnvironmentId.make("fork-environment");
const sourceThreadId = ThreadId.make("source");
const otherThreadId = ThreadId.make("other");
const sourcePath = `/${environmentId}/${sourceThreadId}`;

function ForkButton({ onFinished }: { onFinished: () => void }) {
  // Like ChatView, the rendered thread follows the committed match, not a pending navigation.
  const pathname = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
  const routeThreadRef = {
    environmentId,
    threadId: pathname === sourcePath ? sourceThreadId : otherThreadId,
  };
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  const { onForkFromRunStable } = useTimelineRewind({
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread: makeThreadFixture({ ...routeThreadRef, title: "Source chat" }),
    timelineMessages: [],
    phase: "ready",
    isSendBusy: false,
    isRevertingCheckpoint: false,
    supportsConversationRollback: true,
    activeEnvironmentUnavailable: false,
    activeEnvironmentUnavailableLabel: null,
    promptRef: { current: "" },
    composerRef: { current: null },
    composerDraftTarget: routeThreadRef,
    setThreadError: () => {},
  });
  return (
    <button
      type="button"
      onClick={() =>
        void onForkFromRunStable({ sourceThreadId, runId: RunId.make("reply") }).then(onFinished)
      }
    >
      Fork from this response
    </button>
  );
}

it("opens the response fork when the user stays in its source chat", async () => {
  const finished = Promise.withResolvers<void>();
  mocks.waitForThreadShell.mockResolvedValue(true);
  await using screen = await render(<ForkButton onFinished={finished.resolve} />, {
    router: sourcePath,
  });
  await screen.getByRole("button", { name: "Fork from this response" }).click();
  await finished.promise;

  const [forkRef] = mocks.waitForThreadShell.mock.lastCall!;
  expect(screen.router!.state.location.pathname).toBe(
    `/${forkRef.environmentId}/${forkRef.threadId}`,
  );
});

it("restores a recalled steer prompt and focuses the composer immediately while withdraw and interrupt are still running", async () => {
  const routeThreadRef = { environmentId, threadId: sourceThreadId };
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const steerMessageId = MessageId.make("steer-1");
  const focusAtEnd = vi.fn();
  const resetCursorState = vi.fn();
  const promptRef = { current: "" };
  const withdrawGate = Promise.withResolvers<{ _tag: "Success" }>();
  const interruptGate = Promise.withResolvers<{ _tag: "Success" }>();
  mocks.withdrawSteer.mockReturnValue(withdrawGate.promise);
  mocks.interruptTurn.mockReturnValue(interruptGate.promise);
  mocks.readLocalApi.mockReturnValue({});
  mocks.readEnvironmentScope.mockImplementation(
    (_envId, scope) => scope === AuthOrchestrationOperateScope,
  );
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    rewindingThreadKeys: new Set(),
    pendingRewindsByThreadKey: {},
    sendQueuedBehindRewindThreadKeys: new Set(),
  });

  function SteerUndoHarness() {
    const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
    const { onWithdrawTimelineSteerStable } = useTimelineRewind({
      environmentId,
      routeThreadRef,
      routeThreadKey,
      currentRouteThreadKeyRef,
      activeThread: makeThreadFixture({ ...routeThreadRef, title: "Source chat" }),
      timelineMessages: [
        {
          id: steerMessageId,
          role: "user",
          text: "Steer follow-up prompt",
          runId: RunId.make("run-1"),
          inputIntent: "steer",
          streaming: false,
          createdAt: "2026-06-20T00:00:01.000Z",
          updatedAt: "2026-06-20T00:00:01.000Z",
        },
      ],
      phase: "running",
      isSendBusy: false,
      isRevertingCheckpoint: false,
      supportsConversationRollback: true,
      activeEnvironmentUnavailable: false,
      activeEnvironmentUnavailableLabel: null,
      promptRef,
      composerRef: {
        current: {
          focusAtEnd,
          resetCursorState,
          hasPendingAttachments: () => false,
        } as never,
      },
      composerDraftTarget: routeThreadRef,
      setThreadError: () => {},
    });
    return (
      <button type="button" onClick={() => onWithdrawTimelineSteerStable(steerMessageId)}>
        Undo steer
      </button>
    );
  }

  await using screen = await render(<SteerUndoHarness />, { router: sourcePath });
  await screen.getByRole("button", { name: "Undo steer" }).click();

  // Before either server command resolves, the composer already holds the prompt and focus.
  expect(useComposerDraftStore.getState().getComposerDraft(routeThreadRef)?.prompt).toBe(
    "Steer follow-up prompt",
  );
  expect(promptRef.current).toBe("Steer follow-up prompt");
  expect(resetCursorState).toHaveBeenCalledWith({
    prompt: "Steer follow-up prompt",
    cursor: "Steer follow-up prompt".length,
  });
  expect(focusAtEnd).toHaveBeenCalled();
  expect(useComposerDraftStore.getState().pendingRewindsByThreadKey[routeThreadKey]).toEqual({
    kind: "steer",
    messageId: steerMessageId,
  });

  withdrawGate.resolve({ _tag: "Success" });
  await Promise.resolve();
  expect(mocks.interruptTurn).toHaveBeenCalledTimes(1);
  interruptGate.resolve({ _tag: "Success" });
  await vi.waitFor(() => {
    expect(useComposerDraftStore.getState().rewindingThreadKeys.has(routeThreadKey)).toBe(false);
  });
  expect(
    useComposerDraftStore.getState().pendingRewindsByThreadKey[routeThreadKey],
  ).toBeUndefined();
});

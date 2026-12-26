import { useMessages, msg } from "gt-react";
import * as Option from "effect/Option";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ComposerThreadTarget, PendingThreadRewind } from "../../composerDraftStore";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { SessionPhase } from "../../types";
import { useStableCallback } from "../../hooks/useStableCallback";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { readLocalApi } from "../../localApi";
import { type ChatMessage } from "../../types";
import { newThreadId } from "~/lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { waitForThreadShell } from "../../state/entities";
import { assetEnvironment } from "../../state/assets";
import { readEnvironmentScope, readPreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  restoreRecalledMessageToDraft,
  rewindToMessage,
  type RestoredRecalledDraft,
} from "./chatViewSend";
import {
  makeThreadErrorSetter,
  prepareRevertedMessageAttachments,
  prepareThreadForRewind,
} from "../ChatView.logic";

function projectionHasActiveRun(threadRef: ScopedThreadRef): boolean {
  const projection = Option.getOrNull(
    appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef)).data,
  );
  return (
    projection?.runs.some(
      (run) =>
        run.status === "preparing" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting",
    ) === true || projection?.providerThreads.some((thread) => thread.status === "active") === true
  );
}

function waitForWithdrawnSteerProjection(
  threadRef: ScopedThreadRef,
  messageId: MessageId,
  waitForIdle: boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const threadAtom = environmentThreadDetails.stateAtom(threadRef);
  const isCommitted = () => {
    const projection = Option.getOrNull(appAtomRegistry.get(threadAtom).data);
    if (projection === null) return true;
    const item = projection.turnItems.find(
      (candidate) => candidate.type === "user_message" && candidate.messageId === messageId,
    );
    const withdrawn =
      item === undefined || (item.type === "user_message" && item.withdrawn === true);
    if (!withdrawn) return false;
    return !waitForIdle || !projectionHasActiveRun(threadRef);
  };
  if (isCommitted()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      globalThis.clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const unsubscribe = appAtomRegistry.subscribe(threadAtom, () => {
      if (isCommitted()) finish();
    });
    const timer = globalThis.setTimeout(finish, timeoutMs);
    if (isCommitted()) finish();
  });
}

interface TimelineRewindInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly timelineMessages: ReadonlyArray<ChatMessage>;
  readonly phase: SessionPhase;
  readonly isSendBusy: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly supportsConversationRollback: boolean;
  readonly activeEnvironmentUnavailable: boolean;
  readonly activeEnvironmentUnavailableLabel: string | null;
  readonly promptRef: { current: string };
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
}

/**
 * Going back in a thread's timeline: reverting to an earlier turn (restoring that message into
 * the composer), withdrawing a steer message, and forking a new thread from a run.
 */
export function useTimelineRewind(input: TimelineRewindInput) {
  const m = useMessages();
  const {
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    timelineMessages,
    phase,
    isSendBusy,
    isRevertingCheckpoint,
    supportsConversationRollback,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableLabel,
    promptRef,
    composerRef,
    composerDraftTarget,
    setThreadError,
  } = input;
  const navigate = useNavigate();
  const router = useRouter();
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });

  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const revertThreadCheckpoint = useOrchestrationCommand(threadEnvironment.revertCheckpoint, {
    reportFailure: false,
  });
  const withdrawSteer = useOrchestrationCommand(threadEnvironment.withdrawSteer, {
    reportFailure: false,
  });
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, {
    reportFailure: false,
  });

  const focusRestoredPrompt = (nextPrompt: string) => {
    if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
    promptRef.current = nextPrompt;
    composerRef.current?.resetCursorState({ prompt: nextPrompt, cursor: nextPrompt.length });
    composerRef.current?.focusAtEnd();
    requestAnimationFrame(() => {
      if (currentRouteThreadKeyRef.current === routeThreadKey) composerRef.current?.focusAtEnd();
    });
  };

  const beginPendingRewind = (pendingRewind: PendingThreadRewind) => {
    useComposerDraftStore.setState((store) => ({
      rewindingThreadKeys: new Set(store.rewindingThreadKeys).add(routeThreadKey),
      pendingRewindsByThreadKey: {
        ...store.pendingRewindsByThreadKey,
        [routeThreadKey]: pendingRewind,
      },
    }));
  };

  const endPendingRewind = (options?: { readonly cancelQueuedSend?: boolean }) => {
    useComposerDraftStore.setState((store) => {
      const remainingRewinding = new Set(store.rewindingThreadKeys);
      remainingRewinding.delete(routeThreadKey);
      const remainingPending = { ...store.pendingRewindsByThreadKey };
      delete remainingPending[routeThreadKey];
      if (
        !options?.cancelQueuedSend ||
        !store.sendQueuedBehindRewindThreadKeys.has(routeThreadKey)
      ) {
        return {
          rewindingThreadKeys: remainingRewinding,
          pendingRewindsByThreadKey: remainingPending,
        };
      }
      const remainingQueuedSends = new Set(store.sendQueuedBehindRewindThreadKeys);
      remainingQueuedSends.delete(routeThreadKey);
      return {
        rewindingThreadKeys: remainingRewinding,
        pendingRewindsByThreadKey: remainingPending,
        sendQueuedBehindRewindThreadKeys: remainingQueuedSends,
      };
    });
  };

  const validateDraftCapacityForRecall = (threadId: ThreadId, message: ChatMessage): boolean => {
    if (composerRef.current?.hasPendingAttachments() === true) {
      setThreadError(
        threadId,
        m(msg("Wait for attachments to finish preparing before rewinding.")),
      );
      return false;
    }
    const draft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    if (
      (draft?.images.length ?? 0) +
        (draft?.files.length ?? 0) +
        (message.attachments?.length ?? 0) >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      setThreadError(
        threadId,
        m(msg("Make room for this message's attachments in the composer before rewinding.")),
      );
      return false;
    }
    return true;
  };

  const startOptimisticDraftRestore = (
    message: ChatMessage,
    isCancelled: () => boolean,
  ): Promise<RestoredRecalledDraft> => {
    if ((message.attachments?.length ?? 0) === 0) {
      const restored = restoreRecalledMessageToDraft({
        message,
        files: [],
        draftTarget: composerDraftTarget,
      });
      focusRestoredPrompt(restored.prompt);
      return Promise.resolve(restored);
    }
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      return Promise.reject(new Error(m(msg("The environment is not connected."))));
    }
    return prepareRevertedMessageAttachments({
      message,
      environmentId,
      httpBaseUrl: connection.httpBaseUrl,
      createAssetUrl: createAttachmentAssetUrl,
    }).then((files) => {
      if (isCancelled()) {
        return { prompt: "", rollbackIfUnedited: () => {} };
      }
      const restored = restoreRecalledMessageToDraft({
        message,
        files,
        draftTarget: composerDraftTarget,
      });
      focusRestoredPrompt(restored.prompt);
      return restored;
    });
  };

  const onRevertToTurnCount = async (turnCount: number, messageId: MessageId) => {
    const localApi = readLocalApi();
    if (
      !localApi ||
      !activeThread ||
      isRevertingCheckpoint ||
      useComposerDraftStore.getState().rewindingThreadKeys.has(routeThreadKey) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const message = timelineMessages.find((candidate) => candidate.id === messageId);
    if (!message || message.role !== "user") return;

    if (!supportsConversationRollback) {
      setThreadError(
        activeThread.id,
        m(
          msg(
            "This provider does not support reverting conversation history. Start a new thread instead.",
          ),
        ),
      );
      return;
    }
    if (activeEnvironmentUnavailable) {
      setThreadError(
        activeThread.id,
        activeEnvironmentUnavailableLabel === null
          ? m(msg("The environment is not connected."))
          : m(
              msg`Reconnect ${{ environment: activeEnvironmentUnavailableLabel }} before reverting checkpoints.`,
            ),
      );
      return;
    }
    const threadIsRunning =
      phase === "running" || phase === "connecting" || projectionHasActiveRun(routeThreadRef);
    if (!threadIsRunning && isSendBusy) {
      setThreadError(
        activeThread.id,
        m(msg("Wait for the message to finish sending before undoing.")),
      );
      return;
    }
    if (!validateDraftCapacityForRecall(activeThread.id, message)) return;

    beginPendingRewind({ kind: "turn", targetTurnCount: turnCount, messageId });
    setThreadError(activeThread.id, null);

    let abortedOrFailed = false;
    const draftPromise = startOptimisticDraftRestore(message, () => abortedOrFailed);

    const rewind = await Promise.all([
      draftPromise,
      prepareThreadForRewind(routeThreadRef, turnCount, phase, isSendBusy, async () => {
        const result = await interruptThreadTurn({
          environmentId,
          input: { threadId: activeThread.id },
        });
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) return false;
          throw squashAtomCommandFailure(result);
        }
        return true;
      }),
    ])
      .then(async ([restoredDraft, checkpoint]) => {
        if (checkpoint === null) {
          abortedOrFailed = true;
          restoredDraft.rollbackIfUnedited();
          return { error: null, aborted: true } as const;
        }
        const result = await rewindToMessage({
          message,
          environmentId,
          routeThreadRef,
          threadId: activeThread.id,
          turnCount,
          restoreFiles: false,
          checkpoint,
          draftTarget: composerDraftTarget,
          composerHasPendingAttachments: false,
          restoredDraft,
          createAssetUrl: createAttachmentAssetUrl,
          revertThreadCheckpoint,
        });
        return result.error !== null
          ? ({ error: result.error, aborted: true } as const)
          : ({ error: null, aborted: false } as const);
      })
      .catch(async (error: unknown) => {
        abortedOrFailed = true;
        const restored = await draftPromise.catch(() => null);
        restored?.rollbackIfUnedited();
        return {
          error: thrownErrorMessage(error, m) ?? m(msg("Failed to rewind the thread.")),
          aborted: true,
        } as const;
      });

    endPendingRewind({ cancelQueuedSend: rewind.aborted });
    if (rewind.error !== null) {
      setThreadError(activeThread.id, rewind.error);
    }
  };
  const onRevertToTurnCountStable = useStableCallback(onRevertToTurnCount);

  const onWithdrawSteerMessage = async (messageId: MessageId) => {
    const localApi = readLocalApi();
    if (
      !localApi ||
      !activeThread ||
      isRevertingCheckpoint ||
      useComposerDraftStore.getState().rewindingThreadKeys.has(routeThreadKey) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const message = timelineMessages.find((candidate) => candidate.id === messageId);
    if (
      !message ||
      message.role !== "user" ||
      (message.inputIntent !== "steer" && message.inputIntent !== "promoted_queued_to_steer")
    ) {
      return;
    }
    if (activeEnvironmentUnavailable) {
      setThreadError(
        activeThread.id,
        activeEnvironmentUnavailableLabel === null
          ? m(msg("The environment is not connected."))
          : m(
              msg`Reconnect ${{ environment: activeEnvironmentUnavailableLabel }} before reverting checkpoints.`,
            ),
      );
      return;
    }
    if (!validateDraftCapacityForRecall(activeThread.id, message)) return;

    const shouldInterrupt =
      phase === "running" || phase === "connecting" || projectionHasActiveRun(routeThreadRef);
    beginPendingRewind({ kind: "steer", messageId });
    setThreadError(activeThread.id, null);

    let abortedOrFailed = false;
    const draftPromise = startOptimisticDraftRestore(message, () => abortedOrFailed);

    const outcome = await Promise.all([
      draftPromise,
      (async () => {
        const withdrawResult = await withdrawSteer({
          environmentId,
          input: { threadId: activeThread.id, messageId },
        });
        if (withdrawResult._tag === "Failure") {
          if (isAtomCommandInterrupted(withdrawResult)) return { aborted: true as const };
          throw squashAtomCommandFailure(withdrawResult);
        }
        if (shouldInterrupt) {
          const interruptResult = await interruptThreadTurn({
            environmentId,
            input: { threadId: activeThread.id },
          });
          if (interruptResult._tag === "Failure" && !isAtomCommandInterrupted(interruptResult)) {
            throw squashAtomCommandFailure(interruptResult);
          }
        }
        await waitForWithdrawnSteerProjection(routeThreadRef, messageId, shouldInterrupt);
        return { aborted: false as const };
      })(),
    ])
      .then(([restoredDraft, result]) => {
        if (result.aborted) {
          abortedOrFailed = true;
          restoredDraft.rollbackIfUnedited();
        }
        return { error: null, aborted: result.aborted } as const;
      })
      .catch(async (error: unknown) => {
        abortedOrFailed = true;
        const restored = await draftPromise.catch(() => null);
        restored?.rollbackIfUnedited();
        return {
          error: thrownErrorMessage(error, m) ?? m(msg("Failed to rewind the thread.")),
          aborted: true,
        } as const;
      });

    endPendingRewind({ cancelQueuedSend: outcome.aborted });
    if (outcome.error !== null) {
      setThreadError(activeThread.id, outcome.error);
    }
  };
  const onWithdrawSteerMessageStable = useStableCallback(onWithdrawSteerMessage);

  const onForkFromRun = async (input: {
    readonly sourceThreadId: ThreadId;
    readonly runId: RunId;
  }) => {
    if (!activeThread || activeEnvironmentUnavailable) return;
    const sourcePathname = (router.state.resolvedLocation ?? router.state.location).pathname;
    const targetThreadId = newThreadId();
    const targetThreadRef = scopeThreadRef(environmentId, targetThreadId);
    const result = await forkThreadFromRun({
      environmentId,
      input: {
        sourceThreadId: input.sourceThreadId,
        targetThreadId,
        runId: input.runId,
        title: m(msg`${{ title: activeThread.title }} fork`),
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(
          activeThread.id,
          thrownErrorMessage(error, m) ?? m(msg("Failed to fork this response.")),
        );
      }
      return;
    }
    const targetThreadReady = await waitForThreadShell(targetThreadRef);
    if (!targetThreadReady) {
      setThreadError(
        activeThread.id,
        m(
          msg(
            "The fork was created, but its thread data did not reach this client. Reconnect and try opening it from the sidebar.",
          ),
        ),
      );
      return;
    }
    // The source is the chat on screen; latestLocation also holds a pending navigation away from it.
    if (router.latestLocation.pathname !== sourcePathname) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(targetThreadRef),
    });
  };
  const onForkFromRunStable = useStableCallback(onForkFromRun);
  const onRevertTimelineTurn = (targetTurnCount: number, messageId: MessageId) => {
    void onRevertToTurnCountStable(targetTurnCount, messageId);
  };
  const onRevertTimelineTurnStable = useStableCallback(onRevertTimelineTurn);
  const onWithdrawTimelineSteer = (messageId: MessageId) => {
    void onWithdrawSteerMessageStable(messageId);
  };
  const onWithdrawTimelineSteerStable = useStableCallback(onWithdrawTimelineSteer);
  return {
    onForkFromRunStable,
    onRevertTimelineTurnStable,
    onWithdrawTimelineSteerStable,
  };
}

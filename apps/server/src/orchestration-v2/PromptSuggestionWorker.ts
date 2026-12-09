import {
  isDelegatedAppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { stripAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { resolvePromptSuggestionModelSelection } from "@t3tools/shared/serverSettings";
import { WorkingDirectory } from "@t3tools/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import { repeatsAttachmentPrompt } from "./Adapters/promptSuggestion.ts";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

function humanMessage(message: OrchestrationV2ConversationMessage) {
  return (
    message.role === "user" &&
    message.createdBy === "user" &&
    !message.streaming &&
    !message.scheduledTaskId &&
    !message.notification &&
    !message.delegatedCompletion &&
    !message.workflowScript &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.idleCompaction
  );
}

function delegatedCompletionMessage(
  message: OrchestrationV2ConversationMessage,
): message is OrchestrationV2ConversationMessage & {
  readonly delegatedCompletion: NonNullable<
    OrchestrationV2ConversationMessage["delegatedCompletion"]
  >;
} {
  return (
    message.role === "user" &&
    !message.streaming &&
    message.delegatedCompletion !== undefined &&
    !message.scheduledTaskId &&
    !message.notification &&
    !message.workflowScript &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.idleCompaction
  );
}

function conversationContext(
  data: ProjectionStore.ProjectionRecords<
    "messages" | "subagents" | "plans" | "checkpoints" | "turnItems"
  >,
  run: OrchestrationV2Run,
  initialUserMessage: string | undefined,
) {
  const messages = data.messages.flatMap((message) => {
    if (!(humanMessage(message) || (message.role === "assistant" && !message.streaming))) return [];
    if (message.role === "system") return [];
    const text = stripAttachmentOnlyBootstrapPrompt(message.text).trim();
    return text ? [{ role: message.role, text }] : [];
  });
  const plan = data.plans.findLast((p) => p.runId === run.id && p.status !== "superseded");
  const failed = data.turnItems.findLast(
    (item) => item.status === "failed" || item.type === "error",
  );
  const summary = [
    ...data.subagents
      .filter((child) => child.status === "completed")
      .slice(-3)
      .map((child) =>
        [(child.title ?? child.prompt).slice(0, 80), child.result?.slice(0, 180)]
          .filter(Boolean)
          .join(": "),
      ),
    plan &&
      (plan.kind === "proposed_plan"
        ? plan.markdown
        : plan.steps
            .filter((step) => step.status !== "completed")
            .map((step) => step.text)
            .join(", ")
      ).slice(0, 250),
    failed &&
      (failed.type === "error"
        ? failed.failure.message
        : failed.type === "command_execution"
          ? (failed.output ?? failed.input)
          : failed.title
      )?.slice(-180),
    ...data.checkpoints
      .filter((cp) => cp.runId === run.id)
      .slice(-2)
      .map(
        (cp) =>
          `${cp.filesTotal?.count ?? cp.files.length} changed files: ${cp.files
            .slice(0, 4)
            .map((file) => file.path)
            .join(", ")
            .slice(0, 200)}`,
      ),
  ]
    .filter(Boolean)
    .join("\n");
  const recent = messages.slice(-6);
  const recentBudget = 4500 - (initialUserMessage?.length ?? 0) - summary.length;
  const messageLimit = Math.min(1500, Math.floor(recentBudget / Math.max(1, recent.length)));
  return {
    initialUserMessage,
    recentTurns: recent.map(({ role, text }) => ({ role, text: text.slice(-messageLimit) })),
    contextSummary: summary || undefined,
  };
}

export const start = Effect.fn("PromptSuggestionWorker.start")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const serverCwd = yield* WorkingDirectory;
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const preferences = yield* ServerSettings.ServerSettingsService;
  const generator = yield* TextGeneration.TextGeneration;
  const fibers = yield* FiberMap.make<ThreadId, void, never>();
  const latest = new Map<ThreadId, OrchestrationV2Run>();
  const unsupported = new Map<ThreadId, RunId>();
  const attempted = new Map<ThreadId, RunId>();
  const liveRun = Effect.fn("PromptSuggestionWorker.liveRun")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const state = yield* projections.getThreadRecords(threadId, ["runs", "runtimeRequests"], {
      latestRunLimit: 1,
      runtimeRequestStatuses: ["pending"],
    });
    const run = state.runs[0];
    if (
      state.thread.archivedAt ||
      state.thread.deletedAt ||
      state.runtimeRequests.length ||
      run?.id !== runId ||
      run.status !== "completed"
    )
      return;
    return { thread: state.thread, run };
  });
  const predict = Effect.fn("PromptSuggestionWorker.predict")(function* (
    threadId: ThreadId,
    runId: RunId,
    driverHint?: string,
  ) {
    const settings = yield* preferences.getSettings;
    if (!settings.promptSuggestionsEnabled) return;
    const active = yield* liveRun(threadId, runId);
    if (!active) return;
    const { run, thread } = active;
    if (
      run.delegatedTaskId ||
      run.manualContinuationOfRunId ||
      run.usageLimitContinuationOfRunId ||
      run.restartContinuationOfRunId ||
      thread.workflowRun ||
      isDelegatedAppThread(thread)
    )
      return;
    const driver =
      driverHint ??
      settings.providerInstances[run.providerInstanceId]?.driver ??
      run.providerInstanceId;
    if (driver === "claudeAgent" || (driver === "codex" && unsupported.get(threadId) !== runId))
      return;
    const [source, first] = yield* Effect.all(
      [
        projections.getThreadRecords(threadId, ["messages"], { messageIds: [run.userMessageId] }),
        projections.getThreadRecords(threadId, ["messages"], {
          firstHumanMessage: true,
          messageRoles: ["user"],
        }),
      ],
      { concurrency: "unbounded" },
    );
    const sourceMessage = source.messages[0];
    const isHumanTurn = sourceMessage !== undefined && humanMessage(sourceMessage);
    const delegatedCompletion =
      sourceMessage !== undefined &&
      delegatedCompletionMessage(sourceMessage) &&
      first.messages.some(humanMessage)
        ? sourceMessage.delegatedCompletion
        : undefined;
    if ((!isHumanTurn && delegatedCompletion === undefined) || attempted.get(threadId) === runId)
      return;
    const subagentRunIds =
      delegatedCompletion !== undefined && delegatedCompletion.parentRunId !== runId
        ? [delegatedCompletion.parentRunId, runId]
        : [runId];
    const data = yield* projections.getThreadRecords(
      threadId,
      ["messages", "subagents", "plans", "turnItems", "checkpoints"],
      {
        recentMessageLimit: 12,
        messageRoles: ["user", "assistant"],
        subagentRunIds,
        turnItemRunIds: [runId],
        turnItemStatuses: ["failed"],
        ...(run.checkpointId ? { checkpointIds: [run.checkpointId] } : {}),
      },
    );
    attempted.set(threadId, runId);
    const cwd =
      thread.worktreePath &&
      (yield* fs.exists(thread.worktreePath).pipe(Effect.orElseSucceed(() => false)))
        ? thread.worktreePath
        : serverCwd;
    const { suggestion } = yield* generator
      .generateNextTurnSuggestion({
        cwd,
        projectId: thread.projectId,
        instructions: settings.promptSuggestionInstructions,
        modelSelection: resolvePromptSuggestionModelSelection(settings),
        ...conversationContext(
          data,
          run,
          stripAttachmentOnlyBootstrapPrompt(first.messages[0]?.text ?? "")
            .trim()
            .slice(0, 400) || undefined,
        ),
      })
      .pipe(Effect.timeout("25 seconds"));
    if (
      !suggestion ||
      (isHumanTurn && repeatsAttachmentPrompt({ message: sourceMessage }, suggestion))
    )
      return;
    if (
      !(yield* preferences.getSettings).promptSuggestionsEnabled ||
      !(yield* liveRun(threadId, runId))
    )
      return;
    yield* manager.publishPromptSuggestion({ threadId, runId, text: suggestion });
  });
  const schedule = (threadId: ThreadId, runId: RunId, driver?: string) =>
    FiberMap.run(
      fibers,
      threadId,
      predict(threadId, runId, driver).pipe(
        Effect.catchCause((cause) => Effect.logDebug("Prompt suggestion unavailable", { cause })),
      ),
    );
  const settingsChanges = yield* preferences.subscribeChanges;
  yield* settingsChanges.pipe(
    Stream.runForEach((settings) =>
      settings.promptSuggestionsEnabled
        ? Effect.void
        : FiberMap.clear(fibers).pipe(Effect.andThen(manager.clearPromptSuggestion())),
    ),
    Effect.forkScoped,
  );
  yield* manager.unsupportedPromptSuggestions.pipe(
    Stream.runForEach(({ threadId, runId }) => {
      if (unsupported.get(threadId) === runId) return Effect.void;
      unsupported.set(threadId, runId);
      return latest.get(threadId)?.id === runId && latest.get(threadId)?.status === "completed"
        ? schedule(threadId, runId, "codex")
        : Effect.void;
    }),
    Effect.forkScoped,
  );
  const afterSequence = yield* sink.latestSequence();
  yield* sink.stream({ afterSequence }).pipe(
    Stream.runForEach(({ event }) => {
      const { threadId } = event;
      if (event.type === "thread.deleted" || event.type === "thread.archived") {
        latest.delete(threadId);
        attempted.delete(threadId);
        unsupported.delete(threadId);
        return FiberMap.remove(fibers, threadId).pipe(
          Effect.andThen(manager.clearPromptSuggestion(threadId)),
        );
      }
      if (event.type !== "run.updated" && event.type !== "run.created") return Effect.void;
      const run = event.payload;
      const previous = latest.get(threadId);
      if (
        previous &&
        (previous.ordinal > run.ordinal ||
          (previous.id === run.id && previous.status === run.status))
      )
        return Effect.void;
      latest.set(threadId, run);
      if (event.type === "run.updated" && run.status === "completed")
        return schedule(threadId, run.id, event.driver);
      if (!previous || previous.id !== run.id) {
        attempted.delete(threadId);
        if (unsupported.get(threadId) !== run.id) unsupported.delete(threadId);
        return FiberMap.remove(fibers, threadId).pipe(
          Effect.andThen(manager.clearPromptSuggestion(threadId)),
        );
      }
      return Effect.void;
    }),
    Effect.forkScoped,
  );
});

export const layer = Layer.effectDiscard(start());

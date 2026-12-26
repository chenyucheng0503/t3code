import { MessageId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2Command,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2TurnItem,
  COMPACT_COMMAND_PATTERN,
} from "@t3tools/contracts/orchestrationV2";
import { hasLatestContextUsage } from "@t3tools/contracts/providerRuntime";
import type { AntigravitySettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { antigravityContextBudget } from "../provider/acp/AntigravityContextBudget.ts";
import { isNativeMaintenanceCommand } from "./CommandPolicy.ts";

type Dispatch = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;
export type CompactionCandidate = Pick<
  Dispatch,
  | "text"
  | "attachments"
  | "freshContext"
  | "idleCompaction"
  | "delegatedCompletion"
  | "manualContinuationOfRunId"
  | "restartContinuationOfRunId"
  | "usageLimitContinuationOfRunId"
  | "steerFollowUpOfRunId"
  | "notification"
  | "scheduledTaskId"
>;

export function isAntigravityCompactionCandidate(message: CompactionCandidate) {
  return (
    !message.freshContext &&
    message.idleCompaction === undefined &&
    message.delegatedCompletion === undefined &&
    message.manualContinuationOfRunId === undefined &&
    message.restartContinuationOfRunId === undefined &&
    message.usageLimitContinuationOfRunId === undefined &&
    message.steerFollowUpOfRunId === undefined &&
    message.notification === undefined &&
    message.scheduledTaskId === undefined &&
    !COMPACT_COMMAND_PATTERN.test(message.text.trimStart()) &&
    !isNativeMaintenanceCommand(message)
  );
}

export function antigravityCompactionMessageId(
  config: Pick<AntigravitySettings, "contextWindow" | "autoCompactWindow">,
  provider: OrchestrationV2ProviderThread,
  turnUsage: OrchestrationV2ProviderTurn["tokenUsage"],
  compactions: ReadonlyArray<OrchestrationV2TurnItem>,
) {
  const snapshot = provider.contextUsage;
  const useSnapshot = hasLatestContextUsage(snapshot, turnUsage);
  const usage = useSnapshot ? snapshot : turnUsage;
  const reportedAt = useSnapshot ? snapshot.reportedAt : turnUsage?.updatedAt;
  if (!usage || !reportedAt || !Number.isFinite(Date.parse(reportedAt))) return;
  const { autoCompactThreshold } = antigravityContextBudget(
    config.contextWindow,
    config.autoCompactWindow,
    usage.maxTokens,
  );
  if (!autoCompactThreshold || usage.usedTokens < autoCompactThreshold) return;
  if (
    compactions.some(
      (item) =>
        item.providerThreadId === provider.id &&
        item.completedAt &&
        DateTime.toEpochMillis(item.completedAt) >= Date.parse(reportedAt),
    )
  )
    return;
  return MessageId.make(`agy-auto-compact:${provider.id}:${reportedAt}`);
}

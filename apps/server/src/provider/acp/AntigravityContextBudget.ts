import type { ThreadTokenUsageSnapshot } from "@t3tools/contracts/providerRuntime";

export function antigravityContextBudget(
  contextWindow: string | undefined,
  autoCompactWindow: string | undefined,
  reportedMaxTokens: number | null | undefined,
) {
  const configured = Number(contextWindow) || null;
  const maxTokens =
    configured === null
      ? (reportedMaxTokens ?? null)
      : reportedMaxTokens != null && reportedMaxTokens > 0
        ? Math.min(reportedMaxTokens, configured)
        : configured;
  const autoCompactThreshold =
    Number(autoCompactWindow) ||
    (configured !== null && maxTokens !== null ? Math.floor(maxTokens * 0.9) : null);
  return { maxTokens, autoCompactThreshold };
}

export function applyAntigravityContextBudget(
  usage: ThreadTokenUsageSnapshot,
  contextWindow?: string,
  autoCompactWindow?: string,
): ThreadTokenUsageSnapshot {
  const { maxTokens, autoCompactThreshold } = antigravityContextBudget(
    contextWindow,
    autoCompactWindow,
    usage.maxTokens,
  );
  return {
    ...usage,
    ...(maxTokens && { maxTokens }),
    ...(autoCompactThreshold && { autoCompactThreshold }),
  };
}

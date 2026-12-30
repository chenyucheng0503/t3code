import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import type { ModelTokenPrice } from "@t3tools/contracts/usage";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2ProviderTurnTokenUsage,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type { ThreadStructureTurnItem } from "./models.ts";

export interface ThreadSessionTpsTurn {
  readonly ordinal: number;
  readonly tps: number;
  readonly outputTokens: number;
  readonly durationMs: number;
  readonly live?: boolean;
}

export interface ThreadSessionCacheTurn {
  readonly ordinal: number;
  readonly hitRate: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
}

export interface ThreadSessionMetrics {
  readonly tpsTurns?: ReadonlyArray<ThreadSessionTpsTurn>;
  readonly cacheTurns?: ReadonlyArray<ThreadSessionCacheTurn>;
  readonly tps: number | null;
  readonly tpsOutputTokens: number | null;
  readonly tpsDurationMs: number | null;
  readonly tpsSource: "generation" | "turn" | "live" | null;
  readonly cacheHitRate: number | null;
  readonly cacheInputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly latestTurnTps: number | null;
  readonly latestTurnCacheHitRate: number | null;
  readonly turnCount: number;
}

type Turn = Pick<
  OrchestrationV2ProviderTurn,
  | "id"
  | "providerThreadId"
  | "ordinal"
  | "status"
  | "startedAt"
  | "completedAt"
  | "tokenUsage"
  | "turnTokenUsage"
>;
type Item = Pick<
  ThreadStructureTurnItem,
  "type" | "providerThreadId" | "providerTurnId" | "startedAt" | "completedAt"
>;
type Interval = readonly [number, number];

const generationTypes = new Set<Item["type"]>(["assistant_message", "reasoning", "proposed_plan"]);
const waitTypes = new Set<Item["type"]>([
  "command_execution",
  "dynamic_tool",
  "file_change",
  "file_search",
  "web_search",
  "subagent",
  "user_input_request",
  "approval_request",
  "secret_request",
]);

function mergeIntervalsMs(intervals: readonly Interval[]): number {
  let duration = 0;
  let previousEnd = -Infinity;
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (end > start) {
      duration += Math.max(0, end - Math.max(start, previousEnd));
      previousEnd = Math.max(end, previousEnd);
    }
  }
  return duration;
}

function itemDurationMs(
  items: readonly Item[],
  types: ReadonlySet<Item["type"]>,
  start: number | null,
  end: number | null,
  live = false,
): number {
  const intervals: Interval[] = [];
  for (const item of items) {
    if (!types.has(item.type) || item.startedAt === null) continue;
    const itemEnd =
      item.completedAt === null ? (live ? end : null) : DateTime.toEpochMillis(item.completedAt);
    if (itemEnd === null) continue;
    intervals.push([
      Math.max(start ?? -Infinity, DateTime.toEpochMillis(item.startedAt)),
      Math.min(end ?? Infinity, itemEnd),
    ]);
  }
  return mergeIntervalsMs(intervals);
}

function cacheSample(
  usage?: Pick<OrchestrationV2ProviderTurnTokenUsage, "inputTokens" | "cachedInputTokens"> | null,
) {
  const input = usage?.inputTokens;
  const cached = usage?.cachedInputTokens;
  return input != null &&
    Number.isFinite(input) &&
    input > 0 &&
    cached != null &&
    Number.isFinite(cached) &&
    cached >= 0
    ? { input, cached: Math.min(input, cached) }
    : null;
}

function speed(tokens: number, durationMs: number) {
  return tokens / (durationMs / 1000);
}

export function deriveThreadSessionMetrics(input: {
  readonly providerTurns: ReadonlyArray<Turn>;
  readonly turnItems: ReadonlyArray<Item>;
  readonly providerThread?: Pick<OrchestrationV2ProviderThread, "id"> | null | undefined;
  readonly liveUsage?: OrchestrationV2ProviderTurnTokenUsage | null;
}): ThreadSessionMetrics | null {
  const threadId = input.providerThread?.id;
  const turns = input.providerTurns
    .filter((turn) => threadId == null || turn.providerThreadId === threadId)
    .sort((a, b) => a.ordinal - b.ordinal);
  const itemsByTurn = new Map<Turn["id"], Item[]>();
  for (const item of input.turnItems) {
    if (
      item.providerTurnId == null ||
      (threadId != null && item.providerThreadId != null && item.providerThreadId !== threadId)
    )
      continue;
    const group = itemsByTurn.get(item.providerTurnId);
    if (group) group.push(item);
    else itemsByTurn.set(item.providerTurnId, [item]);
  }

  let cacheInput = 0;
  let cachedInput = 0;
  let latestTurnCacheHitRate: number | null = null;
  let liveCache = cacheSample(input.liveUsage);
  let turnCount = 0;
  const generation: ThreadSessionTpsTurn[] = [];
  const fallback: ThreadSessionTpsTurn[] = [];
  const cacheTurns: ThreadSessionCacheTurn[] = [];
  let liveTurn: Turn | undefined;
  for (const turn of turns) {
    const usage = turn.turnTokenUsage;
    if (usage?.localCommand === true) {
      if (turn.tokenUsage === input.liveUsage) liveCache = null;
      continue;
    }
    if (turn.tokenUsage || usage?.inputTokens != null || usage?.outputTokens != null) turnCount++;
    const cache = cacheSample(usage);
    if (cache) {
      cacheInput += cache.input;
      cachedInput += cache.cached;
      latestTurnCacheHitRate = 100 * (cache.cached / cache.input);
      cacheTurns.push({
        ordinal: turn.ordinal,
        hitRate: latestTurnCacheHitRate,
        inputTokens: cache.input,
        cachedInputTokens: cache.cached,
      });
    }

    if (
      turn.status === "running" &&
      (turn.tokenUsage?.outputTokens ?? 0) > 0 &&
      turn.tokenUsage?.updatedAt
    )
      liveTurn = turn;
    const tokens = usage?.outputTokens;
    if (tokens == null || !Number.isFinite(tokens) || tokens <= 0) continue;
    const items = itemsByTurn.get(turn.id) ?? [];
    const start = turn.startedAt === null ? null : DateTime.toEpochMillis(turn.startedAt);
    const end = turn.completedAt === null ? null : DateTime.toEpochMillis(turn.completedAt);
    const genMs = itemDurationMs(items, generationTypes, start, end);
    if (genMs >= 200) {
      generation.push({
        ordinal: turn.ordinal,
        outputTokens: tokens,
        durationMs: genMs,
        tps: speed(tokens, genMs),
      });
    }
    if (start !== null && end !== null && end - start >= 200) {
      const wallMs = end - start;
      const activeMs = wallMs - itemDurationMs(items, waitTypes, start, end);
      const duration = activeMs >= 200 ? activeMs : wallMs;
      fallback.push({
        ordinal: turn.ordinal,
        outputTokens: tokens,
        durationMs: duration,
        tps: speed(tokens, duration),
      });
    }
  }

  if (cacheInput === 0 && liveCache) {
    cacheInput = liveCache.input;
    cachedInput = liveCache.cached;
    const reportedTurn = turns.findLast((turn) => turn.tokenUsage === input.liveUsage);
    cacheTurns.push({
      ordinal: reportedTurn?.ordinal ?? turns.at(-1)?.ordinal ?? 1,
      hitRate: 100 * (cachedInput / cacheInput),
      inputTokens: cacheInput,
      cachedInputTokens: cachedInput,
    });
  }

  const tpsTurns = generation.length ? generation : fallback;
  let tpsSource: ThreadSessionMetrics["tpsSource"] = generation.length
    ? "generation"
    : fallback.length
      ? "turn"
      : null;
  if (!tpsTurns.length && liveTurn?.tokenUsage?.outputTokens) {
    const tokens = liveTurn.tokenUsage.outputTokens;
    const end = Date.parse(liveTurn.tokenUsage.updatedAt);
    const start = liveTurn.startedAt === null ? null : DateTime.toEpochMillis(liveTurn.startedAt);
    const duration =
      itemDurationMs(itemsByTurn.get(liveTurn.id) ?? [], generationTypes, start, end, true) ||
      (start === null ? 0 : end - start);
    if (duration >= 500 && Number.isFinite(tokens)) {
      tpsTurns.push({
        ordinal: liveTurn.ordinal,
        tps: speed(tokens, duration),
        durationMs: duration,
        outputTokens: tokens,
        live: true,
      });
      tpsSource = "live";
    }
  }

  if (!tpsTurns.length && cacheInput === 0) return null;
  let tokens = 0;
  let duration = 0;
  for (const turn of tpsTurns) {
    tokens += turn.outputTokens;
    duration += turn.durationMs;
  }
  return {
    tpsTurns,
    cacheTurns,
    tps: duration ? speed(tokens, duration) : null,
    tpsSource,
    tpsOutputTokens: tokens || null,
    tpsDurationMs: duration || null,
    latestTurnTps: tpsSource === "live" ? null : (tpsTurns.at(-1)?.tps ?? null),
    cacheHitRate:
      cacheInput > 0 ? Math.min(100, Math.max(0, (cachedInput / cacheInput) * 100)) : null,
    cacheInputTokens: cacheInput || null,
    cachedInputTokens: cacheInput > 0 ? cachedInput : null,
    latestTurnCacheHitRate,
    turnCount,
  };
}

export function turnCostModel(
  turn: Pick<OrchestrationV2ProviderTurn, "model" | "turnTokenUsage"> | null,
  requestedModel: string | undefined,
): string | undefined {
  const usage = turn?.turnTokenUsage;
  if (usage?.usageStatus !== "complete" || usage.localCommand) return undefined;
  // A combined counter for multiple models cannot be split using their names alone.
  if (usage.models && usage.models.length > 1) return undefined;
  const model = usage.models?.[0] ?? turn?.model ?? requestedModel;
  if (model === "auto" || model === "ark-code-latest") {
    return turn?.model && turn.model !== "auto" && turn.model !== "ark-code-latest"
      ? turn.model
      : undefined;
  }
  return model;
}

export function estimateTurnCost(usage: TurnTokenUsage, price: ModelTokenPrice): number | null {
  if (usage.usageStatus !== "complete" || usage.localCommand) return null;
  const cached = Math.min(usage.inputTokens, usage.cachedInputTokens ?? 0);
  const written = Math.min(usage.inputTokens - cached, usage.cacheCreationTokens ?? 0);
  const uncached = usage.inputTokens - cached - written;
  const usd =
    (uncached * price.input +
      cached * price.cacheRead +
      written * price.cacheWrite +
      usage.outputTokens * price.output) /
    1_000_000;
  return Number.isFinite(usd) ? usd : null;
}

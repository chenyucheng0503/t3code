import { ProviderThreadId, ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveThreadSessionMetrics, estimateTurnCost, turnCostModel } from "./sessionMetrics.ts";

type Input = Parameters<typeof deriveThreadSessionMetrics>[0];
type Turn = Input["providerTurns"][number];
type Item = Input["turnItems"][number];

const thread = ProviderThreadId.make("current");
const previous = ProviderThreadId.make("previous");
const time = (ms: number) => DateTime.makeUnsafe(ms);
function turn(ordinal: number, overrides: Partial<Turn> = {}): Turn {
  return {
    id: ProviderTurnId.make(`turn-${ordinal}`),
    ordinal,
    providerThreadId: thread,
    startedAt: time(0),
    completedAt: time(10000),
    status: "completed",
    ...overrides,
  };
}
function usage(inputTokens: number, outputTokens: number, cachedInputTokens?: number) {
  return {
    usageStatus: "complete" as const,
    usageScope: "main_agent" as const,
    hasSubagents: false,
    inputTokens,
    outputTokens,
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
  };
}
function item(turn: Turn, type: Item["type"], start: number, end: number | null): Item {
  return {
    providerThreadId: turn.providerThreadId,
    providerTurnId: turn.id,
    type,
    startedAt: time(start),
    completedAt: end === null ? null : time(end),
  };
}

describe("deriveThreadSessionMetrics", () => {
  it("weights Antigravity turns by merged generation time and cached input, ignoring long tool waits", () => {
    const first = turn(1, { turnTokenUsage: usage(900, 120, 400) });
    const last = turn(2, {
      startedAt: time(10000),
      completedAt: time(12000),
      turnTokenUsage: usage(100, 400, 120),
    });
    const metrics = deriveThreadSessionMetrics({
      providerTurns: [last, first],
      turnItems: [
        item(first, "assistant_message", 9000, 11000),
        item(first, "reasoning", -100, 500),
        item(first, "assistant_message", 400, 1000),
        item(first, "command_execution", 1000, 9000),
        item(last, "proposed_plan", 10000, 12000),
      ],
    });
    expect(metrics).toEqual({
      tpsTurns: [
        { ordinal: 1, tps: 60, outputTokens: 120, durationMs: 2000 },
        { ordinal: 2, tps: 200, outputTokens: 400, durationMs: 2000 },
      ],
      cacheTurns: [
        { ordinal: 1, hitRate: 100 * (400 / 900), inputTokens: 900, cachedInputTokens: 400 },
        { ordinal: 2, hitRate: 100, inputTokens: 100, cachedInputTokens: 100 },
      ],
      tps: 130,
      tpsOutputTokens: 520,
      tpsDurationMs: 4000,
      tpsSource: "generation",
      latestTurnTps: 200,
      cacheHitRate: 50,
      cacheInputTokens: 1000,
      cachedInputTokens: 500,
      latestTurnCacheHitRate: 100,
      turnCount: 2,
    });
  });
  it("uses Codex live output through the report timestamp until per-turn totals arrive", () => {
    const tokenUsage = {
      usedTokens: 1200,
      inputTokens: 1000,
      cachedInputTokens: 200,
      outputTokens: 100,
      updatedAt: DateTime.formatIso(time(5000)),
    };
    const running = turn(1, { status: "running", completedAt: null, tokenUsage });
    const items = [
      item(running, "reasoning", 2000, 2600),
      item(running, "assistant_message", 2500, null),
    ];
    const input = { providerTurns: [running], turnItems: items, liveUsage: tokenUsage };
    expect(deriveThreadSessionMetrics(input)).toMatchObject({
      tpsTurns: [{ ordinal: 1, tps: 100 / 3, outputTokens: 100, durationMs: 3000, live: true }],
      cacheTurns: [{ ordinal: 1, hitRate: 20, inputTokens: 1000, cachedInputTokens: 200 }],
      tpsSource: "live",
      latestTurnTps: null,
      latestTurnCacheHitRate: null,
      tpsDurationMs: 3000,
      tpsOutputTokens: 100,
      tps: 100 / 3,
      cacheHitRate: 20,
      turnCount: 1,
    });
    expect(deriveThreadSessionMetrics({ ...input, turnItems: [] })).toMatchObject({ tps: 20 });
    const completed = {
      ...running,
      status: "completed" as const,
      completedAt: time(6000),
      turnTokenUsage: usage(2000, 500, 600),
    };
    expect(
      deriveThreadSessionMetrics({
        ...input,
        providerTurns: [completed],
        turnItems: [...items.slice(0, 1), item(completed, "assistant_message", 2500, 4500)],
      }),
    ).toMatchObject({
      tpsSource: "generation",
      tpsDurationMs: 2500,
      tps: 200,
      cacheHitRate: 30,
      cacheInputTokens: 2000,
      turnCount: 1,
    });
  });
  it("waits for 500 ms of live output and never treats a settled context snapshot as live speed", () => {
    const live = { usedTokens: 50, outputTokens: 50, updatedAt: DateTime.formatIso(time(499)) };
    const active = turn(1, { tokenUsage: live, status: "running", completedAt: null });
    expect(deriveThreadSessionMetrics({ providerTurns: [active], turnItems: [] })).toBeNull();
    const updated = { ...live, updatedAt: DateTime.formatIso(time(500)) };
    expect(
      deriveThreadSessionMetrics({
        providerTurns: [{ ...active, tokenUsage: updated }],
        turnItems: [],
      }),
    ).toMatchObject({ tps: 100, tpsSource: "live" });
    expect(
      deriveThreadSessionMetrics({
        providerTurns: [turn(1, { tokenUsage: updated })],
        turnItems: [],
      }),
    ).toBeNull();
  });
  it("isolates the active provider thread and accepts items with an unspecified thread", () => {
    const active = turn(2, { turnTokenUsage: usage(100, 50, 0) });
    const retired = turn(1, { providerThreadId: previous, turnTokenUsage: usage(900, 300, 900) });
    const metrics = deriveThreadSessionMetrics({
      providerThread: { id: thread },
      providerTurns: [active, retired],
      turnItems: [
        { ...item(active, "reasoning", 1000, 2000), providerThreadId: null },
        { ...item(active, "assistant_message", 2000, 9000), providerThreadId: previous },
        item(retired, "reasoning", 0, 9000),
      ],
    });
    expect(metrics).toMatchObject({
      turnCount: 1,
      tps: 50,
      tpsSource: "generation",
      cacheHitRate: 0,
      cacheInputTokens: 100,
      cachedInputTokens: 0,
    });
  });
  it("keeps paginated-out turns in cache totals but out of generation speed", () => {
    const old = turn(1, { turnTokenUsage: usage(900, 10000, 0) });
    const current = turn(2, { turnTokenUsage: usage(100, 20, 100) });
    expect(
      deriveThreadSessionMetrics({
        providerTurns: [old, current],
        turnItems: [item(current, "reasoning", 1000, 2000)],
      }),
    ).toMatchObject({
      turnCount: 2,
      tps: 20,
      tpsDurationMs: 1000,
      tpsOutputTokens: 20,
      tpsSource: "generation",
      cacheHitRate: 10,
    });
  });
  it("subtracts overlapping tool and approval waits once and uses wall time when waits fill a turn", () => {
    const first = turn(1, { turnTokenUsage: usage(100, 75) });
    const last = turn(2, { turnTokenUsage: usage(80, 125) });
    const metrics = deriveThreadSessionMetrics({
      providerTurns: [last, first],
      turnItems: [
        item(first, "dynamic_tool", -1000, 4000),
        item(first, "approval_request", 3000, 9000),
        item(first, "reasoning", 9000, 9100),
        item(last, "command_execution", 50, 10200),
      ],
    });
    expect(metrics).toMatchObject({
      tpsSource: "turn",
      tpsTurns: [
        { ordinal: 1, tps: 75, outputTokens: 75, durationMs: 1000 },
        { ordinal: 2, tps: 12.5, outputTokens: 125, durationMs: 10000 },
      ],
      cacheTurns: [],
      tps: 200 / 11,
      tpsOutputTokens: 200,
      tpsDurationMs: 11000,
      latestTurnTps: 12.5,
      cacheHitRate: null,
      cacheInputTokens: null,
      cachedInputTokens: null,
      latestTurnCacheHitRate: null,
    });
  });
  it("distinguishes zero cache hits from unreported or invalid counters", () => {
    const report = { usedTokens: 200, inputTokens: 200, updatedAt: DateTime.formatIso(time(0)) };
    const snapshot = (cachedInputTokens?: number) =>
      deriveThreadSessionMetrics({
        providerTurns: [],
        turnItems: [],
        liveUsage: { ...report, ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }) },
      });
    expect(snapshot(0)).toMatchObject({ cacheHitRate: 0, cachedInputTokens: 0, tps: null });
    expect(snapshot()).toBeNull();
    expect(snapshot(Infinity)).toBeNull();
    expect(snapshot(-1)).toBeNull();
  });
  it("excludes local commands, including their live report, and ignores empty or draft projections", () => {
    const liveUsage = {
      usedTokens: 80,
      inputTokens: 80,
      cachedInputTokens: 40,
      outputTokens: 20,
      updatedAt: DateTime.formatIso(time(5000)),
    };
    const local = turn(1, {
      status: "running",
      tokenUsage: liveUsage,
      turnTokenUsage: { ...usage(200, 100, 100), localCommand: true },
    });
    expect(
      deriveThreadSessionMetrics({
        providerTurns: [local],
        turnItems: [item(local, "assistant_message", 0, 5000)],
        liveUsage,
      }),
    ).toBeNull();
    expect(deriveThreadSessionMetrics({ providerTurns: [], turnItems: [] })).toBeNull();
    expect(deriveThreadSessionMetrics({ providerTurns: [turn(1)], turnItems: [] })).toBeNull();
  });
});

it("prices only this turn's uncached input, cache reads, cache writes and inclusive output", () => {
  const counts = {
    ...usage(100_000, 8_000, 80_000),
    cacheCreationTokens: 12_000,
    reasoningTokens: 7_000,
  };
  const rates = {
    source: "agentPlan",
    input: 2,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    output: 10,
  } as const;
  expect(estimateTurnCost(counts, rates)).toBeCloseTo(0.134, 9);
  expect(estimateTurnCost({ ...counts, localCommand: true }, rates)).toBeNull();
  expect(estimateTurnCost({ ...counts, usageStatus: "partial" }, rates)).toBeNull();
});

it("prices a routed reply by its recorded model and leaves unresolved or mixed routes unpriced", () => {
  const counts = usage(20, 1);
  expect(turnCostModel({ turnTokenUsage: { ...counts, models: ["executed"] } }, "requested")).toBe(
    "executed",
  );
  expect(turnCostModel({ turnTokenUsage: counts }, "ark-code-latest")).toBeUndefined();
  expect(turnCostModel({ turnTokenUsage: { ...counts, models: ["a", "b"] } }, "a")).toBeUndefined();
});

import type {
  ThreadSessionMetrics,
  ThreadSessionTpsTurn,
  ThreadSessionCacheTurn,
} from "@t3tools/client-runtime/state/session-metrics";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";
import { formatContextWindowTokens as tokens } from "../../lib/contextWindow";
import { formatSessionTps } from "../../lib/sessionMetrics";
import { cn } from "../../lib/utils";
import { MetricRing } from "./ComposerMetricPreview";

function useMetricFormats() {
  const gt = useGT();
  const locale = useLocale();
  return {
    speed: (value: number) => gt`${{ speed: formatSessionTps(value, locale) }} tok/s`,
    tokens: (value: number | null) => tokens(value, locale),
    seconds: (ms: number) =>
      gt`${{ seconds: (ms / 1000).toLocaleString(locale, { maximumFractionDigits: 1 }) }} s`,
    rate: (value: number) =>
      (value / 100).toLocaleString(locale, {
        style: "percent",
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
  };
}

const width = 280;
const height = 48;

function gaugeScale(value: number) {
  if (value <= 0) return 10;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function SpeedHistory({
  turns,
  average,
}: {
  turns: readonly ThreadSessionTpsTurn[];
  average: number;
}) {
  const gt = useGT();
  const fmt = useMetricFormats();
  const [selected, select] = useState<number | null>(null);
  const sample = turns.find((turn) => turn.ordinal === selected) ?? turns[turns.length - 1]!;
  const peak = Math.max(average, ...turns.map((turn) => turn.tps));
  const step = width / turns.length;
  const y = (v: number) => height - (v / (peak || 1)) * (height - 3);
  const describe = (turn: ThreadSessionTpsTurn) =>
    gt`#${{ ordinal: turn.ordinal }} · ${{ speed: fmt.speed(turn.tps) }} · ${{ count: fmt.tokens(turn.outputTokens) }} tokens · ${{ duration: fmt.seconds(turn.durationMs) }}`;
  return (
    <div className="space-y-1 text-2xs text-muted-foreground">
      <div className="text-right">{fmt.speed(peak)}</div>
      <svg
        data-session-tps-chart="true"
        className="block w-full"
        viewBox={`0 0 ${width} ${height}`}
        onPointerLeave={() => select(null)}
      >
        {turns.map((turn, i) => {
          const top = y(turn.tps);
          const barWidth = Math.min(18, step * 0.72);
          return (
            <g
              key={turn.ordinal}
              tabIndex={0}
              role="img"
              aria-label={describe(turn)}
              className="cursor-pointer outline-none"
              onPointerEnter={() => select(turn.ordinal)}
              onFocus={() => select(turn.ordinal)}
              onBlur={() => select(null)}
            >
              <rect x={step * i} width={step} height={height} fill="transparent" />
              <rect
                x={step * (i + 0.5) - barWidth / 2}
                y={top}
                width={barWidth}
                height={height - top}
                rx="2"
                className={
                  (selected !== null ? turn.ordinal === selected : i === turns.length - 1)
                    ? "fill-info"
                    : "fill-info/45"
                }
              />
            </g>
          );
        })}
        <line
          x2={width}
          y1={y(average)}
          y2={y(average)}
          strokeDasharray="3 3"
          className="pointer-events-none stroke-muted-foreground/60"
        />
      </svg>
      <div>{describe(sample)}</div>
    </div>
  );
}

function CacheHistory({ turns }: { turns: readonly ThreadSessionCacheTurn[] }) {
  const gt = useGT();
  const fmt = useMetricFormats();
  const [selected, select] = useState<number | null>(null);
  const step = (width - 8) / (turns.length - 1);
  const points = turns.map((turn, i) => ({
    x: 4 + i * step,
    y: 4 + (1 - turn.hitRate / 100) * (height - 8),
  }));
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const line = points.slice(1).reduce((path, p, i) => {
    const prev = points[i]!;
    const mid = (prev.x + p.x) / 2;
    return path + ` C${mid} ${prev.y}, ${mid} ${p.y}, ${p.x} ${p.y}`;
  }, `M${first.x} ${first.y}`);
  const describe = (turn: ThreadSessionCacheTurn) =>
    gt`#${{ ordinal: turn.ordinal }} · ${{ rate: fmt.rate(turn.hitRate) }} cached`;
  const latest = turns[turns.length - 1]!;
  const sample = turns.find((turn) => turn.ordinal === selected);
  return (
    <div className="space-y-1 text-2xs text-muted-foreground">
      <svg
        data-session-cache-chart="true"
        className="block w-full"
        viewBox={`0 0 ${width} ${height}`}
        onPointerLeave={() => select(null)}
      >
        {[4, height / 2].map((y) => (
          <line
            key={y}
            x2={width}
            y1={y}
            y2={y}
            strokeDasharray="2 3"
            className="stroke-muted-foreground/25"
          />
        ))}
        <path d={line + ` L${last.x} ${height - 4} H${first.x} Z`} className="fill-success/12" />
        <path d={line} fill="none" strokeWidth="2" className="stroke-success" />
        {turns.map((turn, i) => (
          <g
            key={turn.ordinal}
            tabIndex={0}
            role="img"
            aria-label={describe(turn)}
            className="cursor-pointer outline-none"
            onPointerEnter={() => select(turn.ordinal)}
            onFocus={() => select(turn.ordinal)}
            onBlur={() => select(null)}
          >
            <rect x={points[i]!.x - step / 2} width={step} height={height} fill="transparent" />
            <circle
              cx={points[i]!.x}
              cy={points[i]!.y}
              r={(selected !== null ? selected === turn.ordinal : turn === latest) ? 3.5 : 2}
              className="fill-success"
            />
          </g>
        ))}
      </svg>
      <div>{sample ? describe(sample) : gt`Latest: ${{ rate: fmt.rate(latest.hitRate) }}`}</div>
    </div>
  );
}

export function SessionMetricsDetails({ metrics }: { metrics: ThreadSessionMetrics }) {
  const gt = useGT();
  const fmt = useMetricFormats();
  const { tps, cacheHitRate, turnCount, latestTurnTps, latestTurnCacheHitRate } = metrics;
  const speeds = metrics.tpsTurns?.slice(-20) ?? [];
  const hits = metrics.cacheTurns?.slice(-20) ?? [];
  const uncached = (metrics.cacheInputTokens ?? 0) - (metrics.cachedInputTokens ?? 0);
  const scale = tps ? gaugeScale(tps) : 10;
  return (
    <div className="space-y-3 p-3 text-xs tabular-nums">
      {tps !== null && (
        <section className="space-y-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <span>{gt`Output speed`}</span>
            {metrics.tpsSource === "live" && (
              <span className="rounded bg-muted px-1 text-2xs font-normal text-muted-foreground">{gt`Live`}</span>
            )}
            <span className="ml-auto">{fmt.speed(tps)}</span>
          </h3>
          {speeds.length >= 2 ? (
            <SpeedHistory turns={speeds} average={tps} />
          ) : (
            <div data-session-tps-gauge="true" className="space-y-0.5">
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-info"
                  style={{ width: `${(100 * tps) / scale}%` }}
                />
              </div>
              <div className="flex justify-between text-2xs text-muted-foreground">
                <span>0</span>
                <span>{fmt.speed(scale)}</span>
              </div>
            </div>
          )}
          <dl className="flex justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5">
            <div>
              <dt className="text-2xs text-muted-foreground">{gt`Output`}</dt>
              <dd>{gt`${{ count: fmt.tokens(metrics.tpsOutputTokens) }} tokens`}</dd>
            </div>
            <div>
              <dt className="text-2xs text-muted-foreground">{gt`Duration`}</dt>
              <dd>{fmt.seconds(metrics.tpsDurationMs ?? 0)}</dd>
            </div>
            {turnCount > 1 && latestTurnTps !== null && (
              <div>
                <dt className="text-2xs text-muted-foreground">{gt`Latest turn`}</dt>
                <dd>{fmt.speed(latestTurnTps)}</dd>
              </div>
            )}
          </dl>
        </section>
      )}
      {cacheHitRate !== null && (
        <section className={cn("space-y-2", tps !== null && "border-t border-border/60 pt-3")}>
          <h3 className="flex items-center gap-2 font-semibold">
            <span>{gt`Cache hit rate`}</span>
            <span className="ml-auto">{fmt.rate(cacheHitRate)}</span>
            <MetricRing
              percent={cacheHitRate}
              tone={
                cacheHitRate >= 80
                  ? "stroke-success"
                  : cacheHitRate >= 50
                    ? "stroke-warning"
                    : "stroke-muted-foreground"
              }
            />
          </h3>
          <div data-session-cache-bar="true" className="h-2 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-muted-foreground/25">
              <div className="h-full bg-success" style={{ width: `${cacheHitRate}%` }} />
            </div>
          </div>
          <dl className="space-y-1 text-muted-foreground">
            {(
              [
                [gt`Cached`, "bg-success", metrics.cachedInputTokens, cacheHitRate],
                [gt`Uncached`, "bg-muted-foreground/25", uncached, 100 - cacheHitRate],
              ] as const
            ).map(([label, tone, count, rate]) => (
              <div key={label} className="flex items-center justify-between">
                <dt className="flex items-center gap-1.5">
                  <span className={cn("size-2 rounded-sm", tone)} />
                  {label}
                </dt>
                <dd>
                  {fmt.tokens(count)} · {fmt.rate(rate)}
                </dd>
              </div>
            ))}
          </dl>
          {hits.length >= 2 ? (
            <CacheHistory turns={hits} />
          ) : (
            turnCount > 1 &&
            latestTurnCacheHitRate !== null && (
              <span className="inline-flex rounded bg-muted px-1.5 py-0.5 text-2xs">{gt`Latest: ${{ rate: fmt.rate(latestTurnCacheHitRate) }}`}</span>
            )
          )}
        </section>
      )}
    </div>
  );
}

import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadSessionMetrics } from "@t3tools/client-runtime/state/session-metrics";
import { useGT, useLocale, useMessages } from "gt-react";
import { useId } from "react";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import { formatSessionTps } from "../../lib/sessionMetrics";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

type Size = "sm" | "xs";
const circumference = 2 * Math.PI * 6.5;
const triggerClasses =
  "shrink-0 cursor-default items-center rounded-(--control-radius) outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function SessionStats({ metrics, size }: { metrics: ThreadSessionMetrics; size: Size }) {
  const tooltipId = useId();
  const gt = useGT();
  const locale = useLocale();
  const { tps, cacheHitRate, turnCount } = metrics;
  const percent = cacheHitRate === null ? null : Math.round(cacheHitRate);
  const tokens = formatContextWindowTokens(metrics.tpsOutputTokens);
  const seconds = ((metrics.tpsDurationMs ?? 0) / 1000).toLocaleString(locale, {
    maximumFractionDigits: 1,
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-describedby={tooltipId}
            data-composer-session-stats="true"
            className={cn(
              triggerClasses,
              "hidden gap-1.5 px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground tabular-nums hover:text-foreground sm:inline-flex",
              size === "sm" ? "h-7" : "h-6",
            )}
          />
        }
      >
        {tps !== null && gt`${{ speed: formatSessionTps(tps, locale, true) }} t/s`}
        {tps !== null && percent !== null && (
          <span aria-hidden="true" className="text-muted-foreground/45">
            ·
          </span>
        )}
        {percent !== null && gt`Cache ${{ percent }}%`}
      </TooltipTrigger>
      <TooltipPopup id={tooltipId} role="tooltip" side="top">
        <div className="flex flex-col gap-0.5 tabular-nums">
          {tps !== null && (
            <>
              <span className="text-foreground">{gt`Output speed: ${{ speed: formatSessionTps(tps, locale) }} tok/s`}</span>
              <span className="text-muted-foreground">{gt`${{ tokens }} output tokens in ${{ seconds }} s`}</span>
              {turnCount > 1 && metrics.latestTurnTps !== null && (
                <span className="text-muted-foreground">{gt`Latest turn: ${{ speed: formatSessionTps(metrics.latestTurnTps, locale) }} tok/s`}</span>
              )}
            </>
          )}
          {cacheHitRate !== null && (
            <>
              <span className="text-foreground">{gt`Cache hit rate: ${{ rate: cacheHitRate.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }}%`}</span>
              <span className="text-muted-foreground">{gt`${{ cached: formatContextWindowTokens(metrics.cachedInputTokens) }} of ${{ input: formatContextWindowTokens(metrics.cacheInputTokens) }} input tokens cached`}</span>
              {turnCount > 1 && metrics.latestTurnCacheHitRate !== null && (
                <span className="text-muted-foreground">{gt`Latest turn: ${{ rate: metrics.latestTurnCacheHitRate.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }}% cached`}</span>
              )}
            </>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function ContextRing({ usage, size }: { usage: ContextWindowSnapshot; size: Size }) {
  const tooltipId = useId();
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const percent = usage.maxTokens != null && usage.maxTokens > 0 ? usage.usedPercentage : null;
  const used = percent === null ? null : Math.round(percent);
  const displayPercent = percent !== null && usage.usedTokens > 0 ? Math.max(3, percent) : 0;
  const usedTokens = formatContextWindowTokens(usage.usedTokens);
  const label =
    used === null ? gt`Context: ${{ usedTokens }} tokens used` : gt`Context: ${{ used }}% used`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-describedby={tooltipId}
            aria-label={label}
            data-composer-context-ring="true"
            className={cn(
              triggerClasses,
              "inline-flex justify-center",
              size === "sm" ? "size-7" : "size-6",
            )}
          />
        }
      >
        <svg
          aria-hidden="true"
          className="size-4 -rotate-90"
          viewBox="0 0 18 18"
          fill="none"
          strokeWidth="2"
        >
          <circle className="stroke-muted-foreground/22" cx="9" cy="9" r={6.5} />
          {used === null ? (
            <circle
              className="stroke-muted-foreground/60"
              cx="9"
              cy="9"
              r={6.5}
              strokeDasharray="3 2.5"
            />
          ) : (
            <circle
              cx="9"
              cy="9"
              r={6.5}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - displayPercent / 100)}
              className={cn(
                "transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none",
                used >= 90
                  ? "stroke-error"
                  : used >= 80
                    ? "stroke-warning"
                    : "stroke-foreground/75",
              )}
            />
          )}
        </svg>
      </TooltipTrigger>
      <TooltipPopup id={tooltipId} role="tooltip" side="top">
        <div className="flex flex-col gap-0.5 tabular-nums">
          <span className="text-foreground">{label}</span>
          {usage.maxTokens != null && usage.maxTokens > 0 && (
            <span className="text-muted-foreground">{gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: usage.maxTokens.toLocaleString(locale) }} tokens`}</span>
          )}
          {used !== null && usage.remainingTokens !== null && (
            <span className="text-muted-foreground">{gt`${{ remaining: usage.remainingTokens.toLocaleString(locale) }} tokens remaining`}</span>
          )}
          {usage.autoCompactThreshold != null && usage.autoCompactThreshold > 0 && (
            <span className="text-muted-foreground">
              {formatContextWindowCompactionMessage(usage.autoCompactThreshold, m, locale)}
            </span>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

export function ComposerSessionMetrics({
  contextWindow,
  sessionMetrics,
  size,
}: {
  contextWindow: ContextWindowSnapshot | null;
  sessionMetrics: ThreadSessionMetrics | null;
  size: Size;
}) {
  if (contextWindow === null && sessionMetrics === null) return null;
  return (
    <div
      data-composer-session-metrics="true"
      className={cn(
        "flex shrink-0 items-center gap-0.5",
        contextWindow === null && "max-sm:hidden",
      )}
    >
      {sessionMetrics !== null &&
        (sessionMetrics.tps !== null || sessionMetrics.cacheHitRate !== null) && (
          <SessionStats metrics={sessionMetrics} size={size} />
        )}
      {contextWindow !== null && <ContextRing usage={contextWindow} size={size} />}
    </div>
  );
}

import type { ServerProvider, ServerProviderUsageLimits } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useLocale, useMessages } from "gt-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { UsageRefreshWarning, isUsageOutdated } from "../usage/UsageRefreshWarning";
import { ComposerMetricPreview, MetricRing } from "./ComposerMetricPreview";

function quotaText(percent: number) {
  return percent <= 10
    ? "text-error-foreground"
    : percent <= 20
      ? "text-warning-foreground"
      : "text-muted-foreground";
}

function QuotaDetails({
  limits,
  now,
  groups,
}: {
  limits: ServerProviderUsageLimits;
  now: number;
  groups: ReadonlyArray<{ title: string; windows: ServerProviderUsageLimits["windows"] }>;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const checked = new Date(limits.checkedAt).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <div className="space-y-3 p-3 text-xs tabular-nums">
      <div className="text-muted-foreground">{gt`Usage`}</div>
      {groups.map(({ title, windows }) => {
        if (!windows.length) return null;
        return (
          <section key={title} className="space-y-2">
            <h3 className="font-semibold text-foreground">{title}</h3>
            {windows.map((window) => {
              const percent = remainingPercent(window);
              const reset = window.resetsAt ? Date.parse(window.resetsAt) : 0;
              return (
                <div key={window.id} className="flex items-start justify-between gap-3">
                  <div>
                    {window.kind === "weekly"
                      ? gt`Weekly limit`
                      : window.kind === "session"
                        ? gt`5h limit`
                        : window.label}
                    {reset > now && (
                      <div className="text-muted-foreground">{gt`Resets in ${{ duration: formatDuration(reset - now, m) }}`}</div>
                    )}
                  </div>
                  <span className={cn("flex items-center gap-2", quotaText(percent))}>
                    {gt`${{ percent }}% left`}
                    <MetricRing
                      percent={percent}
                      tone={
                        percent <= 10
                          ? "stroke-error"
                          : percent <= 20
                            ? "stroke-warning"
                            : "stroke-success"
                      }
                    />
                  </span>
                </div>
              );
            })}
          </section>
        );
      })}
      <UsageRefreshWarning limits={limits} now={now} />
      <footer className="border-t border-border/60 pt-2 text-2xs text-muted-foreground">{gt`Last checked ${{ time: checked }}`}</footer>
    </div>
  );
}

export function ComposerWeeklyQuota({
  provider,
  model,
  multiple,
  size,
}: {
  provider: Pick<ServerProvider, "driver" | "usageLimits"> | undefined;
  model: string;
  multiple: boolean;
  size: "sm" | "xs";
}) {
  const gt = useGT();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const limits = provider?.usageLimits;
  const driver = provider?.driver;
  if (multiple || (driver !== "antigravity" && driver !== "codex") || !limits || limits.unavailable)
    return null;
  const weekly = limits.windows.find(
    (window) =>
      window.kind === "weekly" && (driver === "codex" || window.modelIds?.includes(model)),
  );
  if (!weekly) return null;
  const groups =
    driver === "codex"
      ? [{ title: "Codex", windows: [weekly] }]
      : [true, false].map((gemini) => ({
          title: gemini ? gt`Gemini Models` : gt`Claude and GPT models`,
          windows: limits.windows
            .filter((window) => window.id.startsWith("gemini-") === gemini)
            .sort((a, b) => Number(b.kind === "weekly") - Number(a.kind === "weekly")),
        }));
  const percent = remainingPercent(weekly);
  const outdated = isUsageOutdated(limits, now);
  return (
    <ComposerMetricPreview
      details={<QuotaDetails limits={limits} now={now} groups={groups} />}
      trigger={
        <button
          type="button"
          aria-label={
            outdated
              ? gt`Weekly limit: ${{ percent }}% left (outdated)`
              : gt`Weekly limit: ${{ percent }}% left`
          }
          className={cn(
            "inline-flex shrink-0 items-center rounded-(--control-radius) px-1.5 text-xs font-medium whitespace-nowrap tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            size === "sm" ? "h-7" : "h-6",
            outdated ? "text-warning-foreground" : quotaText(percent),
          )}
        />
      }
    >
      {outdated && <span aria-hidden="true" className="me-1 size-1.5 rounded-full bg-warning" />}
      {percent}%
    </ComposerMetricPreview>
  );
}

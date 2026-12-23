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
  balance,
}: {
  limits: ServerProviderUsageLimits;
  now: number;
  balance: string | undefined;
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
      {balance !== undefined && (
        <div className="flex justify-between">
          <span>{gt`Credits`}</span>
          <span>{balance}</span>
        </div>
      )}
      <UsageRefreshWarning limits={limits} now={now} />
      <footer className="border-t border-border/60 pt-2 text-2xs text-muted-foreground">{gt`Last checked ${{ time: checked }}`}</footer>
    </div>
  );
}

export function ComposerWeeklyQuota({
  showCredits = false,
  provider,
  model,
  multiple,
  size,
}: {
  showCredits?: boolean;
  provider: Pick<ServerProvider, "driver" | "usageLimits"> | undefined;
  model: string;
  multiple: boolean;
  size: "sm" | "xs";
}) {
  const gt = useGT();
  const locale = useLocale();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const limits = provider?.usageLimits;
  const driver = provider?.driver;
  const plan =
    driver === "claudeAgent" && limits?.windows.some((window) => window.id === "agent-plan");
  if (
    multiple ||
    (!plan && driver !== "antigravity" && driver !== "codex") ||
    !limits ||
    limits.unavailable
  )
    return null;
  if (plan && typeof limits.creditBalance !== "number") return null;
  const weekly = limits.windows.find(
    (window) =>
      window.kind === "weekly" && (driver === "codex" || window.modelIds?.includes(model)),
  );
  const codex = driver === "codex";
  const session = codex
    ? limits.windows.find(
        (window) => window.kind === "session" && (window.windowDurationMins ?? 300) === 300,
      )
    : undefined;
  const balance =
    !codex && !plan
      ? undefined
      : limits.creditBalance === "unlimited"
        ? "∞"
        : (limits.creditBalance?.toLocaleString(locale, {
            maximumFractionDigits: 2,
            minimumFractionDigits: 2,
          }) ?? "–");
  const creditMode = plan || (codex && (showCredits || (!weekly && !session)));
  if (!plan && !weekly && !session && !(codex && (showCredits || limits.creditBalance != null)))
    return null;
  const planName = "Agent Plan";
  const groups =
    plan || codex
      ? [{ title: plan ? planName : "Codex", windows: limits.windows }]
      : [true, false].map((gemini) => ({
          title: gemini ? gt`Gemini Models` : gt`Claude and GPT models`,
          windows: limits.windows
            .filter((window) => window.id.startsWith("gemini-") === gemini)
            .sort((a, b) => Number(b.kind === "weekly") - Number(a.kind === "weekly")),
        }));
  const percent = weekly ? remainingPercent(weekly) : 0;
  const summary = plan
    ? `${planName} $${balance}`
    : creditMode
      ? `${gt`Credits`} ${balance}`
      : codex
        ? [session && `5h ${remainingPercent(session)}%`, weekly && `7d ${percent}%`]
            .filter(Boolean)
            .join(" · ")
        : `${percent}%`;
  const outdated = isUsageOutdated(limits, now);
  return (
    <ComposerMetricPreview
      details={<QuotaDetails limits={limits} now={now} groups={groups} balance={balance} />}
      trigger={
        <button
          type="button"
          aria-label={
            codex || plan
              ? summary
              : outdated
                ? gt`Weekly limit: ${{ percent }}% left (outdated)`
                : gt`Weekly limit: ${{ percent }}% left`
          }
          className={cn(
            "inline-flex shrink-0 items-center rounded-(--control-radius) px-1.5 text-xs font-medium whitespace-nowrap tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            size === "sm" ? "h-7" : "h-6",
            outdated
              ? "text-warning-foreground"
              : creditMode
                ? "text-muted-foreground"
                : quotaText(
                    Math.min(session ? remainingPercent(session) : 100, weekly ? percent : 100),
                  ),
          )}
        />
      }
    >
      {outdated && <span aria-hidden="true" className="me-1 size-1.5 rounded-full bg-warning" />}
      {summary}
    </ComposerMetricPreview>
  );
}

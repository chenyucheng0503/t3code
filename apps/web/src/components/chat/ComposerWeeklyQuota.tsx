import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useLocale, useMessages } from "gt-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { UsageRefreshWarning, isUsageOutdated } from "../usage/UsageRefreshWarning";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import cardArt from "./agent-plan-card.svg?url";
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
    driver === "claudeAgent" && limits?.windows.find((window) => window.id === "agent-plan");
  if (
    multiple ||
    (!plan && driver !== "antigravity" && driver !== "codex") ||
    !limits ||
    limits.unavailable
  )
    return null;
  if (plan) {
    if (typeof limits.creditBalance !== "number") return null;
    return (
      <PlanWallet
        limits={limits}
        plan={plan}
        balance={limits.creditBalance}
        now={now}
        size={size}
      />
    );
  }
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
  const balance = !codex
    ? undefined
    : limits.creditBalance === "unlimited"
      ? "∞"
      : (limits.creditBalance?.toLocaleString(locale, {
          maximumFractionDigits: 2,
          minimumFractionDigits: 2,
        }) ?? "–");
  const creditMode = codex && (showCredits || (!weekly && !session));
  if (!weekly && !session && !(codex && (showCredits || limits.creditBalance != null))) return null;
  const groups = codex
    ? [{ title: "Codex", windows: limits.windows }]
    : [true, false].map((gemini) => ({
        title: gemini ? gt`Gemini Models` : gt`Claude and GPT models`,
        windows: limits.windows
          .filter((window) => window.id.startsWith("gemini-") === gemini)
          .sort((a, b) => Number(b.kind === "weekly") - Number(a.kind === "weekly")),
      }));
  const percent = weekly ? remainingPercent(weekly) : 0;
  const summary = creditMode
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
            codex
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

function PlanWallet({
  limits,
  plan,
  balance,
  now,
  size,
}: {
  limits: ServerProviderUsageLimits;
  plan: ServerProviderUsageLimits["windows"][number];
  balance: number;
  now: number;
  size: "sm" | "xs";
}) {
  const locale = useLocale();
  const gt = useGT();
  const m = useMessages();
  const money = (amount: number) =>
    "$" + amount.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const reset = plan.resetsAt ? Date.parse(plan.resetsAt) : 0;
  const days = Math.ceil((reset - now) / 86_400_000);
  // The local helper includes the rounded monthly allowance in the window label.
  const quota = Number(/^Agent Plan · \$(\d+(?:\.\d+)?)$/.exec(plan.label)?.[1]);
  const percent = remainingPercent(plan);
  const outdated = isUsageOutdated(limits, now);
  const time = new Date(limits.checkedAt).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const brand = "Agent Plan";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={brand + " " + money(balance)}
            className={cn(
              "group inline-flex shrink-0 items-center gap-1.5 rounded-(--control-radius) px-1.5 text-xs font-medium tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              size === "sm" ? "h-7" : "h-6",
              outdated ? "text-warning-foreground" : "text-muted-foreground",
            )}
          />
        }
      >
        {outdated && <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />}
        <span className="relative h-4 w-6 overflow-hidden rounded-sm shadow-sm ring-1 ring-white/20 motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:-rotate-6">
          <img src={cardArt} alt="" className="absolute inset-0 size-full" />
        </span>
        {money(balance)}
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" sideOffset={8} padding="none">
        <div className="max-h-(--available-height) w-64 max-w-[calc(100vw-2rem)] overflow-y-auto text-xs tabular-nums">
          <div className="relative isolate flex aspect-[5/3] flex-col justify-between overflow-hidden rounded-xl px-4 py-3 text-white shadow-md">
            <div className="absolute inset-0 -z-10">
              <img src={cardArt} alt="" className="absolute inset-0 size-full" />
            </div>
            <strong className="self-end pt-1 text-base font-bold italic">{brand}</strong>
            <div className="text-3xl font-semibold tracking-tight">{money(balance)}</div>
            <div className="flex items-center justify-between text-white/85">
              {gt`Monthly balance`}
              <span>{gt`${{ percent }}% left`}</span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-white/20">
              <div
                className={cn(
                  "h-full rounded-full",
                  percent <= 10 ? "bg-error" : percent <= 20 ? "bg-warning" : "bg-success",
                )}
                style={{ width: percent + "%" }}
              />
            </div>
          </div>
          <div className="mx-2 space-y-3 rounded-b-lg border border-t-0 border-border bg-popover p-4 text-popover-foreground">
            <dl className="grid grid-cols-[1fr_auto] gap-y-2 [&_dd]:text-end [&_dd]:font-medium [&_dt]:text-muted-foreground">
              {Number.isFinite(quota) && (
                <>
                  <dt>{gt`Monthly allowance`}</dt>
                  <dd>{money(quota)}</dd>
                  <dt>{gt`Used this month`}</dt>
                  <dd>{money((quota * plan.usedPercent) / 100)}</dd>
                </>
              )}
              {days > 0 && !outdated && (
                <>
                  <dt>{gt`Available per day`}</dt>
                  <dd>{money(balance / days)}</dd>
                </>
              )}
              {reset > 0 && (
                <>
                  <dt>{gt`Resets`}</dt>
                  <dd>
                    {new Date(reset).toLocaleString(locale, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </dd>
                </>
              )}
            </dl>
            <UsageRefreshWarning limits={limits} now={now} />
            <footer className="space-y-1 border-t border-dashed border-border pt-2 text-2xs text-muted-foreground">
              {reset > now && (
                <div className="text-xs font-medium text-foreground">{gt`Resets in ${{ duration: formatDuration(reset - now, m) }}`}</div>
              )}
              <div>{gt`Last checked ${{ time }}`}</div>
            </footer>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

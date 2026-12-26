import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { T, Var, useLocale, useGT, part, plural } from "gt-react";

export function isUsageOutdated(limits: ServerProviderUsageLimits, now: number) {
  return Boolean(
    limits.refreshFailure &&
    (limits.refreshFailure.consecutiveFailures >= 2 ||
      now - Date.parse(limits.checkedAt) >= 15 * 60_000),
  );
}

export function UsageRefreshWarning({
  limits,
  now,
}: {
  limits: ServerProviderUsageLimits;
  now: number;
}) {
  const locale = useLocale();
  const gt = useGT();
  const failure = limits.refreshFailure;
  if (!failure) return null;
  const time = new Date(failure.failedAt).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const count = failure.consecutiveFailures;
  return (
    <div className="space-y-0.5 rounded-md bg-warning/10 px-2 py-1.5 text-xs text-warning-foreground">
      <div className="font-medium">
        {isUsageOutdated(limits, now) ? <T>Usage data is outdated</T> : <T>Last refresh failed</T>}
      </div>
      {count >= 2 && (
        <div>{gt`${plural({ count }, { one: part`${{ count }} consecutive failure`, other: part`${{ count }} consecutive failures` })}`}</div>
      )}
      <div>
        <T>
          Last attempt <Var name="time">{time}</Var>
        </T>
      </div>
      {failure.message && <div className="break-words">{failure.message}</div>}
    </div>
  );
}

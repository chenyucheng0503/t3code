import type {
  ProviderUsageLimitsUpdate,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { sanitizeProviderFailureText } from "./failure.ts";

export function usageProbeFailureMessage(text: string): string {
  return sanitizeProviderFailureText(
    text
      .trim()
      .replace(/^Error:\s*/i, "")
      .replace(/\s+/g, " "),
    240,
  );
}

export function makeUsageProbeLogger() {
  let consecutiveFailures = 0;
  return Effect.fnUntraced(function* (
    driver: string,
    probed: ServerProviderUsageLimits | undefined,
    resolved: ServerProviderUsageLimits | undefined,
  ) {
    if (!probed) return;
    if (probed.unavailable?.reason !== "probeFailed") {
      consecutiveFailures = 0;
      return;
    }
    consecutiveFailures = resolved?.refreshFailure?.consecutiveFailures ?? consecutiveFailures + 1;
    yield* Effect.logWarning("Usage limit probe failed", {
      driver,
      failedAt: probed.checkedAt,
      consecutiveFailures,
      ...(resolved?.refreshFailure ? { lastCheckedAt: resolved.checkedAt } : {}),
      reason: usageProbeFailureMessage(probed.unavailable.message ?? "") || "Usage probe failed.",
    });
  });
}

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

export function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function sortWindows(
  windows: Iterable<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  return [...windows].toSorted(
    (left, right) =>
      WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id),
  );
}

export function makeUsageLimits(input: {
  readonly checkedAt: string;
  readonly windows: Iterable<ServerProviderUsageWindow>;
  readonly hasCredits?: boolean | undefined;
}): ServerProviderUsageLimits {
  return {
    checkedAt: input.checkedAt,
    windows: sortWindows(input.windows),
    ...(input.hasCredits ? { hasCredits: true } : {}),
  };
}

export function makeUnavailableUsageLimits(input: {
  readonly checkedAt: string;
  readonly reason: "unsupported" | "probeFailed";
  readonly message?: string;
}): ServerProviderUsageLimits {
  return {
    checkedAt: input.checkedAt,
    windows: [],
    unavailable: {
      reason: input.reason,
      ...(input.message ? { message: input.message } : {}),
    },
  };
}

export function applyUsageLimitsUpdate(input: {
  readonly previous: ServerProviderUsageLimits | undefined;
  readonly update: ProviderUsageLimitsUpdate;
  readonly checkedAt: string;
}): ServerProviderUsageLimits | undefined {
  const { previous, update } = input;
  const nextHasCredits = update.hasCredits === undefined ? previous?.hasCredits : update.hasCredits;
  const creditBalance =
    update.creditBalance === undefined ? previous?.creditBalance : update.creditBalance;
  const hasCreditsChanged =
    Boolean(nextHasCredits) !== Boolean(previous?.hasCredits) ||
    creditBalance !== previous?.creditBalance;
  if (
    (update.windows.length === 0 && !hasCreditsChanged) ||
    previous?.unavailable?.reason === "unsupported"
  ) {
    return previous;
  }
  if (previous?.refreshFailure && update.windows.length === 0) {
    return { ...previous, creditBalance, hasCredits: nextHasCredits };
  }
  const merged = new Map(previous?.windows.map((window) => [window.id, window] as const));
  // Codex repeats unchanged limits on token ticks; avoid allocating snapshots for no-ops.
  let changed =
    hasCreditsChanged || (previous?.refreshFailure !== undefined && update.windows.length > 0);
  for (const window of update.windows) {
    const existing = merged.get(window.id);
    const next: ServerProviderUsageWindow = {
      ...window,
      usedPercent: clampPercent(window.usedPercent),
      ...(window.resetsAt === undefined && existing?.resetsAt !== undefined
        ? { resetsAt: existing.resetsAt }
        : {}),
      ...(window.windowDurationMins === undefined && existing?.windowDurationMins !== undefined
        ? { windowDurationMins: existing.windowDurationMins }
        : {}),
    };
    if (existing === undefined || !usageWindowEquals(existing, next)) {
      merged.set(window.id, next);
      changed = true;
    }
  }
  if (!changed && previous !== undefined) {
    return previous;
  }
  const unavailable =
    previous === undefined ? { reason: "probeFailed" as const } : previous.unavailable;
  return {
    ...makeUsageLimits({
      checkedAt: input.checkedAt,
      windows: merged.values(),
      hasCredits: nextHasCredits,
    }),
    creditBalance,
    ...(previous?.resetCredits !== undefined ? { resetCredits: previous.resetCredits } : {}),
    ...(previous?.zeroSpendCap ? { zeroSpendCap: true } : {}),
    ...(unavailable !== undefined ? { unavailable } : {}),
  };
}

function usageWindowEquals(a: ServerProviderUsageWindow, b: ServerProviderUsageWindow): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.label === b.label &&
    a.usedPercent === b.usedPercent &&
    (a.modelIds === b.modelIds ||
      (a.modelIds !== undefined &&
        b.modelIds !== undefined &&
        a.modelIds.length === b.modelIds.length &&
        a.modelIds.every((id, index) => id === b.modelIds?.[index]))) &&
    (a.providerIds === b.providerIds ||
      (a.providerIds !== undefined &&
        b.providerIds !== undefined &&
        a.providerIds.length === b.providerIds.length &&
        a.providerIds.every((id, index) => id === b.providerIds?.[index]))) &&
    a.resetsAt === b.resetsAt &&
    a.windowDurationMins === b.windowDurationMins
  );
}

export function resolveUsageLimitsAfterProbe(input: {
  readonly published: ServerProviderUsageLimits | undefined;
  readonly probed: ServerProviderUsageLimits | undefined;
}): ServerProviderUsageLimits | undefined {
  const { published, probed } = input;
  if (
    probed?.unavailable?.reason === "probeFailed" &&
    published &&
    !published.unavailable &&
    !published.needsUsageAccess
  ) {
    return {
      ...published,
      refreshFailure: {
        failedAt: probed.checkedAt,
        consecutiveFailures: (published.refreshFailure?.consecutiveFailures ?? 0) + 1,
        ...(probed.unavailable.message ? { message: probed.unavailable.message } : {}),
      },
    };
  }
  if (!probed || probed.unavailable) return probed;
  const { refreshFailure: _failure, ...fresh } = probed;
  const limits = probed.refreshFailure ? fresh : probed;
  if (
    published &&
    !published.unavailable &&
    !probed.needsUsageAccess &&
    Date.parse(published.checkedAt) > Date.parse(probed.checkedAt)
  ) {
    return {
      ...limits,
      checkedAt: published.checkedAt,
      windows: published.windows,
      ...(published.creditBalance !== undefined ? { creditBalance: published.creditBalance } : {}),
    };
  }
  return limits;
}

/** What a provider reports when its limits need the user's usage access first. */
const needsUsageAccessLimits: Effect.Effect<ServerProviderUsageLimits> = Effect.map(
  DateTime.now,
  (now) => ({ checkedAt: DateTime.formatIso(now), windows: [], needsUsageAccess: true }),
);

/** Runs a limits read that opens the provider's own sign-in files only once the user allows usage access. */
export const withUsageAccess = <E, R>(
  usageAccess: Effect.Effect<boolean>,
  read: Effect.Effect<ServerProviderUsageLimits, E, R>,
): Effect.Effect<ServerProviderUsageLimits, E, R> =>
  Effect.flatMap(usageAccess, (allowed) => (allowed ? read : needsUsageAccessLimits));

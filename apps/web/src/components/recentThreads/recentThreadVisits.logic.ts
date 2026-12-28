import { effectiveSnoozed, threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { SidebarThreadSummary } from "../../types";
import {
  hasUnseenCompletion,
  isSidebarThreadWoke,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { hasSideChatUnseenCompletion } from "./recentSideChats.logic";

const RECENT_THREAD_LIMIT = 20;

export function recentThreadStatus(
  thread: SidebarThreadSummary,
  localVisit: string | undefined,
  now: string,
  hasUnsentDraft = false,
) {
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit);
  const row = { ...thread, lastVisitedAt };
  return {
    status: resolveSidebarRowStatus(row),
    isUnread: thread.lineage.sideChat
      ? hasSideChatUnseenCompletion(thread, localVisit)
      : hasUnseenCompletion(row),
    isWoke: isSidebarThreadWoke({
      wokeAt: threadWokeAt(thread, { now }),
      lastVisitedAt,
      settledOverride: thread.settledOverride,
    }),
    snoozed: effectiveSnoozed(thread, { now }),
    hasUnsentDraft,
  };
}

export function recentThreadPriority({
  status,
  isUnread,
  isWoke,
  snoozed,
  hasUnsentDraft = false,
}: Omit<ReturnType<typeof recentThreadStatus>, "hasUnsentDraft"> & {
  readonly hasUnsentDraft?: boolean;
}) {
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return 0;
    case "failed":
    case "limited":
      return 2;
    case "working":
    case "preparing":
    case "waiting":
      return 3;
    case "ready":
      // Woke replaces Done in the row until the wake is acknowledged.
      if (isWoke) return 4;
      if (isUnread) return 1;
      return snoozed ? 5 : hasUnsentDraft ? 6 : 8;
    case "connecting":
    case "reconnecting":
    case "offline":
      return isWoke ? 4 : snoozed ? 5 : hasUnsentDraft ? 6 : 7;
  }
}

export function selectRecentThreads<T>(
  items: readonly T[],
  rank: (item: T) => {
    priority: number;
    recentUse: number;
    current?: boolean;
    visitIndex?: number | undefined;
  },
) {
  // Compute status once per candidate before applying the limit. The switcher's
  // current row is a cancel target and doesn't consume a destination slot.
  const ranked = items
    .map((item) => ({ item, ...rank(item) }))
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        b.recentUse - a.recentUse ||
        (a.visitIndex ?? Infinity) - (b.visitIndex ?? Infinity),
    );
  let destinations = 0;
  return ranked
    .filter((row) => row.current || ++destinations <= RECENT_THREAD_LIMIT)
    .map((row) => row.item);
}

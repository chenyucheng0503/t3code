import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { SidebarThreadSummary } from "../../types";
import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
  type SidebarThreadStatus,
} from "../Sidebar.logic";

export function hasSideChatUnseenCompletion(
  thread: SidebarThreadSummary,
  localLastVisitedAt?: string,
) {
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const run = thread.latestRun;
  return lastVisitedAt
    ? hasUnseenCompletion({ ...thread, lastVisitedAt })
    : Boolean(
        run?.completedAt &&
        Number.isFinite(Date.parse(run.completedAt)) &&
        run.status !== "interrupted" &&
        run.status !== "cancelled",
      );
}

const activeStatuses = new Set<SidebarThreadStatus>([
  "preparing",
  "working",
  "waiting",
  "approval",
  "input",
  "request",
  "failed",
  "limited",
]);

function isRecentSideChatEligible(thread: SidebarThreadSummary, status: SidebarThreadStatus) {
  return activeStatuses.has(status) || thread.latestRun?.status === "completed";
}

function isRecentSideChatAttentionActive(
  thread: SidebarThreadSummary,
  status: SidebarThreadStatus,
  localLastVisitedAt?: string,
) {
  return activeStatuses.has(status) || hasSideChatUnseenCompletion(thread, localLastVisitedAt);
}

export function recentSideChats(
  visible: readonly SidebarThreadSummary[],
  shells: readonly SidebarThreadSummary[],
  delegatedUnderParent: ReadonlySet<string>,
  localVisits: Readonly<Record<string, string>> | undefined,
) {
  const chats = new Map<
    SidebarThreadSummary,
    { parentKey: string; parentThreadTitle: string | null; attentionActive: boolean }
  >();
  const sideChats = visible.filter(({ lineage }) => lineage.sideChat === true);
  if (sideChats.length === 0) return chats;
  const shellByKey = new Map(
    shells.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]),
  );
  for (const thread of sideChats) {
    const { environmentId, lineage } = thread;
    const ref = { environmentId, threadId: thread.id };
    if (
      thread.delegatedFrom != null ||
      lineage.parentThreadId === null ||
      lineage.relationshipToParent === "subagent" ||
      lineage.workflowStep ||
      thread.archivedAt !== null ||
      thread.handoff?.state === "departed" ||
      delegatedUnderParent.has(threadKey(ref))
    )
      continue;
    const parentKey = scopedThreadKey({ environmentId, threadId: lineage.parentThreadId });
    const parent = shellByKey.get(parentKey);
    if (parent && parent.archivedAt !== null) continue;
    const localVisit = localVisits?.[scopedThreadKey(ref)];
    const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit);
    const status = resolveSidebarRowStatus({ ...thread, lastVisitedAt });
    if (isRecentSideChatEligible(thread, status)) {
      chats.set(thread, {
        parentKey,
        parentThreadTitle: parent?.title ?? null,
        attentionActive: isRecentSideChatAttentionActive(thread, status, localVisit),
      });
    }
  }
  return chats;
}

import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { recentThreadStatus } from "./recentThreadVisits.logic";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { useGT, useMessages } from "gt-react";
import { AlarmClockIcon, CornerDownRightIcon, SquarePenIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import {
  useEnvironmentIdentities,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { textDirection } from "../../textDirection";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { resolveSidebarTopStatus } from "../Sidebar.logic";
import { RelativeTimeLabel, SidebarProviderStack } from "../sidebar/SidebarThreadRow";
import {
  EMPTY_PROVIDER_ENTRIES,
  sidebarProviderEntriesAtom,
} from "../sidebar/sidebarProviderEntries";
import { ThreadTopStatusLabel } from "../sidebar/ThreadTopStatus";

export function useRecentThreadRowDetails(thread: SidebarThreadSummary, now: string) {
  const gt = useGT();
  const m = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const hasUnsentDraft = useThreadHasUnsentDraft(threadRef);
  const deadline = Date.parse(thread.snoozedUntil ?? "");
  const passed = useDeadlinePassed(Number.isFinite(deadline) ? deadline : null);
  const { status, isWoke, isUnread, snoozed } = recentThreadStatus(
    thread,
    localLastVisitedAt,
    passed && thread.snoozedUntil ? thread.snoozedUntil : now,
    hasUnsentDraft,
  );
  const topStatus = resolveSidebarTopStatus(
    { status, goalActive: thread.goal?.status === "active", isWoke, isUnread },
    m,
  );
  const environmentLabel =
    useEnvironmentIdentities().find(
      (environment) => environment.environmentId === thread.environmentId,
    )?.label ??
    (thread.environmentId !== primaryEnvironmentId
      ? gt({ context: "machine location" })`Remote`
      : null);
  const snoozeLabel = snoozed
    ? gt({ context: "thread status" })`Snoozed`
    : isWoke && topStatus?.icon !== "woke"
      ? gt({ context: "thread status: woke from snooze" })`Woke`
      : null;
  return { status, topStatus, snoozeLabel, environmentLabel, hasUnsentDraft };
}

function RecentThreadSubtitle(props: {
  thread: SidebarThreadSummary;
  project: ProjectFaviconProject | null;
  environmentLabel: string | null;
  parentThreadTitle: string | null;
}) {
  const { thread, project, environmentLabel } = props;
  const machine = useEnvironmentMachines().get(thread.environmentId) ?? "server";
  const entries = useAtomValue(sidebarProviderEntriesAtom).get(thread.environmentId);
  return (
    <>
      {props.parentThreadTitle ? (
        <>
          <span className="max-w-[50%] shrink-0 truncate text-foreground/70">
            {props.parentThreadTitle}
          </span>
          {project || environmentLabel ? (
            <span className="shrink-0 text-muted-foreground/70">·</span>
          ) : null}
          {project ? <ProjectFavicon project={project} className="size-3 shrink-0" /> : null}
        </>
      ) : null}
      {project ? (
        <span className={cn("max-w-[40%] truncate", !props.parentThreadTitle && "shrink-0")}>
          {project.title}
        </span>
      ) : null}
      {environmentLabel ? (
        <>
          {project ? <span className="shrink-0 text-muted-foreground/70">·</span> : null}
          <EnvironmentMachineIcon
            aria-hidden
            kind={machine}
            className="size-3.5 shrink-0 text-icon-muted"
          />
          <span className="min-w-0 flex-1 truncate">{environmentLabel}</span>
        </>
      ) : (
        <span className="flex-1" />
      )}
      <SidebarProviderStack
        thread={thread}
        providerEntryByInstanceId={entries ?? EMPTY_PROVIDER_ENTRIES}
      />
    </>
  );
}

export function RecentThreadRowBody(props: {
  thread: SidebarThreadSummary;
  project: ProjectFaviconProject | null;
  title: ReactNode;
  active: boolean;
  current: boolean;
  details: ReturnType<typeof useRecentThreadRowDetails>;
  ariaHidden?: boolean;
  titleContext?: ReactNode;
  parentThreadTitle?: string | null;
  pullRequestNumber?: ReactNode;
  matchLine?: ReactNode;
  messageTimestamp?: string | undefined;
}) {
  const {
    thread,
    project,
    title,
    details: { status, topStatus, snoozeLabel, environmentLabel, hasUnsentDraft },
  } = props;
  const gt = useGT();
  const timestamp =
    props.messageTimestamp ??
    (snoozeLabel || topStatus || props.current ? null : resolveThreadActivityTimestamp(thread));
  const showCurrent = !snoozeLabel && !topStatus && props.current && !props.messageTimestamp;
  const hasMeta = Boolean(hasUnsentDraft || snoozeLabel || topStatus || showCurrent || timestamp);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5 text-sm">
      {thread.lineage.sideChat ? (
        <span className="inline-flex size-4 shrink-0 items-center justify-center">
          <CornerDownRightIcon aria-hidden className="size-3.5 text-muted-foreground/80" />
        </span>
      ) : project ? (
        <ProjectFavicon project={project} className="size-4 shrink-0" />
      ) : (
        <span aria-hidden className="size-4 shrink-0" />
      )}
      <span aria-hidden={props.ariaHidden || undefined} className="flex min-w-0 flex-1 flex-col">
        <span className="flex h-5 min-w-0 items-center gap-1.5">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {thread.lineage.sideChat ? (
              <span className="inline-flex shrink-0 items-center rounded border border-border/70 bg-muted/60 px-1 py-0.5 font-mono text-3xs font-medium leading-none text-muted-foreground">
                btw
              </span>
            ) : null}
            <span
              className={cn(
                "min-w-0 truncate",
                props.active ? "font-medium text-foreground" : "font-normal text-foreground/90",
              )}
              dir={typeof title === "string" ? textDirection(title) : undefined}
            >
              {title}
            </span>
            {props.titleContext}
          </span>
          {props.pullRequestNumber}
          {hasMeta ? (
            <span
              data-slot="recent-thread-meta"
              className={cn(
                "flex shrink-0 items-center gap-1.5 text-xs tabular-nums",
                props.active ? "text-foreground/85" : "text-muted-foreground",
              )}
            >
              {hasUnsentDraft ? (
                <span
                  role="img"
                  aria-label={gt`Unsent draft`}
                  data-slot="recent-thread-draft"
                  className="inline-flex shrink-0 items-center text-warning-foreground"
                >
                  <SquarePenIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-warning-foreground"
                  />
                </span>
              ) : null}
              {snoozeLabel ? (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 font-medium",
                    topStatus && "text-warning-foreground",
                  )}
                >
                  <AlarmClockIcon aria-hidden className="size-4" />
                  {snoozeLabel}
                </span>
              ) : null}
              {topStatus ? (
                <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
              ) : showCurrent ? (
                gt({ context: "the thread you are on now" })`Current`
              ) : null}
              {timestamp ? (
                <time dateTime={timestamp}>
                  <RelativeTimeLabel timestamp={timestamp} />
                </time>
              ) : null}
            </span>
          ) : null}
        </span>
        <span className="flex h-4 min-w-0 items-center gap-1.5 text-secondary-label text-xs">
          {props.matchLine ?? (
            <RecentThreadSubtitle
              thread={thread}
              project={project}
              environmentLabel={environmentLabel}
              parentThreadTitle={props.parentThreadTitle ?? null}
            />
          )}
        </span>
      </span>
    </span>
  );
}

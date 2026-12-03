import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentIdentities, useEnvironmentMachines } from "../../state/environments";
import { textDirection } from "../../textDirection";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import {
  hasUnseenCompletion,
  isSidebarThreadWoke,
  resolveSidebarRowStatus,
  resolveSidebarTopStatus,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { RelativeTimeLabel, SidebarProviderStack } from "../sidebar/SidebarThreadRow";
import {
  EMPTY_PROVIDER_ENTRIES,
  sidebarProviderEntriesAtom,
} from "../sidebar/sidebarProviderEntries";
import { ThreadTopStatusLabel } from "../sidebar/ThreadTopStatus";

export function useRecentThreadRowDetails(thread: SidebarThreadSummary, now: string) {
  const m = useMessages();
  const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const status = resolveSidebarRowStatus({ ...thread, lastVisitedAt });
  const topStatus = resolveSidebarTopStatus(
    {
      status,
      goalActive: thread.goal?.status === "active",
      isWoke: isSidebarThreadWoke({
        wokeAt: threadWokeAt(thread, { now }),
        lastVisitedAt,
        settledOverride: thread.settledOverride,
      }),
      isUnread: hasUnseenCompletion({ ...thread, lastVisitedAt }),
    },
    m,
  );
  const environmentLabel =
    useEnvironmentIdentities().find(
      (environment) => environment.environmentId === thread.environmentId,
    )?.label ?? null;
  return { status, topStatus, environmentLabel };
}

function RecentThreadSubtitle(props: {
  thread: SidebarThreadSummary;
  project: ProjectFaviconProject | null;
  environmentLabel: string | null;
}) {
  const { thread, project, environmentLabel } = props;
  const machine = useEnvironmentMachines().get(thread.environmentId) ?? "server";
  const entries = useAtomValue(sidebarProviderEntriesAtom).get(thread.environmentId);
  return (
    <>
      {project ? <span className="max-w-[40%] shrink-0 truncate">{project.title}</span> : null}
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
  pullRequestNumber?: ReactNode;
  matchLine?: ReactNode;
  messageTimestamp?: string | undefined;
}) {
  const {
    thread,
    project,
    title,
    details: { status, topStatus, environmentLabel },
  } = props;
  const gt = useGT();
  const timestamp =
    props.messageTimestamp ??
    (topStatus || props.current ? null : resolveThreadActivityTimestamp(thread));
  const showCurrent = !topStatus && props.current && !props.messageTimestamp;
  const hasMeta = Boolean(topStatus || showCurrent || timestamp);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5 text-sm">
      {project ? (
        <ProjectFavicon project={project} className="size-4 shrink-0" />
      ) : (
        <span aria-hidden className="size-4 shrink-0" />
      )}
      <span
        aria-hidden={props.ariaHidden || undefined}
        className="flex min-w-0 flex-1 flex-col"
      >
        <span className="flex h-5 min-w-0 items-center gap-1.5">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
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
            />
          )}
        </span>
      </span>
    </span>
  );
}

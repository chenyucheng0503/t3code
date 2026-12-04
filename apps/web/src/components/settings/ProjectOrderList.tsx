import {
  pickableProjectGroups,
  groupIconFallbacks,
} from "@t3tools/client-runtime/state/project-grouping";
import { DEFAULT_UNIFIED_SETTINGS, SidebarProjectSortOrder } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";

import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { moveProjectGroup, seedManualProjectOrder } from "../../projectOrder";
import {
  projectGroupsSpanEnvironments,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { ProjectOrderDragContext, SortableProjectRow } from "../ProjectOrderDrag";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const SIDEBAR_PROJECT_SORT_ORDER_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: msg("Last user message"),
  created_at: msg("Created at"),
  manual: msg("Manual"),
};
const isSidebarProjectSortOrder = Schema.is(SidebarProjectSortOrder);

export function ProjectOrderSetting() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const sortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const groups = pickableProjectGroups(useSidebarProjectGroups(), {
    respectPinned: sortOrder !== "manual",
  });
  return (
    <SettingsRow
      {...setting("project-order")}
      description={<T>Order of projects in the sidebar project picker and command palette.</T>}
      resetAction={
        sortOrder !== DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder ? (
          <SettingResetButton
            ariaLabel={gt`Reset project order to default`}
            onClick={() =>
              void updateClientSettings({
                sidebarProjectSortOrder: DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={sortOrder}
          onValueChange={(value) => {
            if (isSidebarProjectSortOrder(value)) {
              if (value === "manual") seedManualProjectOrder(groups);
              void updateClientSettings({ sidebarProjectSortOrder: value });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={gt`Project order`}>
            <SelectValue>{m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[sortOrder])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {SidebarProjectSortOrder.literals.map((sortOrder) => (
              <SelectItem hideIndicator key={sortOrder} value={sortOrder}>
                {m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[sortOrder])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    >
      {sortOrder === "manual" && <ProjectOrderList groups={groups} />}
    </SettingsRow>
  );
}

function ProjectOrderList({ groups }: { groups: readonly SidebarProjectSnapshot[] }) {
  const gt = useGT();
  const projects = groups.filter((group) => !group.isScratch);
  const showEnvironments = projectGroupsSpanEnvironments(projects);
  if (projects.length === 0) return null;
  return (
    <ProjectOrderDragContext
      ids={projects.map((group) => group.projectKey)}
      onMove={(from, to) => moveProjectGroup(groups, from, to)}
    >
      <ol
        aria-label={gt`Project order`}
        className="divide-y divide-border/60 rounded-lg border border-border/60"
      >
        {projects.map((group, index) => {
          const name = group.displayName;
          const move = (direction: number) => {
            const target = projects[index + direction];
            if (target) moveProjectGroup(groups, group.projectKey, target.projectKey);
          };
          return (
            <SortableProjectRow
              as="li"
              key={group.projectKey}
              id={group.projectKey}
              name={name}
              className="flex items-center gap-2 px-2 py-1.5 data-dragging:relative data-dragging:z-10 data-dragging:bg-background"
            >
              {(handle) => (
                <>
                  <span className="w-5 text-center text-xs tabular-nums text-muted-foreground">
                    {index + 1}
                  </span>
                  <ProjectFavicon
                    project={group}
                    fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                    className="size-4 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{name}</div>
                    {showEnvironments && (
                      <div className="truncate text-xs text-muted-foreground">
                        {[
                          ...new Set(
                            group.memberProjects.map(
                              (member) => member.environmentLabel ?? member.environmentId,
                            ),
                          ),
                        ].join(", ")}
                      </div>
                    )}
                  </div>
                  {handle}
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Move ${{ name }} up`}
                    disabled={index === 0}
                    onClick={() => move(-1)}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Move ${{ name }} down`}
                    disabled={index === projects.length - 1}
                    onClick={() => move(1)}
                  >
                    <ArrowDownIcon />
                  </Button>
                </>
              )}
            </SortableProjectRow>
          );
        })}
      </ol>
    </ProjectOrderDragContext>
  );
}

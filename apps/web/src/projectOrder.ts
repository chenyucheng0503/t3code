import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";

import { getClientSettings, updateClientSettings } from "./hooks/useSettings";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import { useUiStateStore } from "./uiStateStore";

function memberKeys(group: SidebarProjectSnapshot) {
  return group.memberProjects.map(getProjectOrderKey);
}

export function seedManualProjectOrder(groups: readonly SidebarProjectSnapshot[]) {
  const state = useUiStateStore.getState();
  if (state.projectOrder.length === 0) state.setProjectOrder(groups.flatMap(memberKeys));
}

export function moveProjectGroup(
  groups: readonly SidebarProjectSnapshot[],
  from: string,
  to: string,
) {
  const fromIndex = groups.findIndex((group) => group.projectKey === from);
  const toIndex = groups.findIndex((group) => group.projectKey === to);
  const source = groups[fromIndex];
  const target = groups[toIndex];
  if (!source || !target || source === target || source.isScratch || target.isScratch) return;
  useUiStateStore.getState().reorderProjects(groups, fromIndex, toIndex);
  if (getClientSettings().sidebarProjectSortOrder !== "manual") {
    void updateClientSettings({ sidebarProjectSortOrder: "manual" });
  }
}

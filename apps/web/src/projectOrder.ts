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
  const source = groups.find((group) => group.projectKey === from);
  const target = groups.find((group) => group.projectKey === to);
  if (!source || !target || source === target || source.isScratch || target.isScratch) return;
  const state = useUiStateStore.getState();
  state.reorderProjects(groups.flatMap(memberKeys), memberKeys(source), memberKeys(target));
  if (getClientSettings().sidebarProjectSortOrder !== "manual") {
    void updateClientSettings({ sidebarProjectSortOrder: "manual" });
  }
}

import { create } from "zustand";

/** This window's thread visits, most recent first. Lives in memory only. */
export const useThreadVisits = create<readonly string[]>(() => []);

export function readThreadVisits(): readonly string[] {
  return useThreadVisits.getState();
}

export function recordThreadVisit(threadKey: string): void {
  useThreadVisits.setState(
    (visits) =>
      visits[0] === threadKey ? visits : [threadKey, ...visits.filter((key) => key !== threadKey)],
    true,
  );
}

let switcherOpen = false;
const switcherOpenListeners = new Set<() => void>();

export function isRecentThreadSwitcherOpen(): boolean {
  return switcherOpen;
}

export function setRecentThreadSwitcherOpen(open: boolean): void {
  if (open === switcherOpen) return;
  switcherOpen = open;
  for (const listener of switcherOpenListeners) listener();
}

export function subscribeToRecentThreadSwitcherOpen(listener: () => void): () => void {
  switcherOpenListeners.add(listener);
  return () => switcherOpenListeners.delete(listener);
}

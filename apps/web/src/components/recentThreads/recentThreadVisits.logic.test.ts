import { expect, it } from "vite-plus/test";
import { recentThreadPriority, selectRecentThreads } from "./recentThreadVisits.logic";

it("ranks visible states before recency, including overlapping snooze labels", () => {
  const rank = (
    status: Parameters<typeof recentThreadPriority>[0]["status"],
    isUnread = false,
    isWoke = false,
    snoozed = false,
  ) => recentThreadPriority({ status, isUnread, isWoke, snoozed });
  expect([
    rank("approval"),
    rank("input"),
    rank("action"),
    rank("request"),
    rank("ready", true),
    rank("failed"),
    rank("limited"),
    rank("working"),
    rank("preparing"),
    rank("waiting"),
    rank("ready", true, true),
    rank("ready", false, false, true),
    rank("connecting"),
    rank("reconnecting"),
    rank("offline"),
    rank("ready"),
  ]).toEqual([0, 0, 0, 0, 1, 2, 2, 3, 3, 3, 4, 5, 6, 6, 6, 7]);
  expect(rank("working", false, false, true)).toBe(3);
  expect(rank("offline", false, false, true)).toBe(5);
});

it("selects old high-priority rows before truncation and keeps the current row selectable", () => {
  const idle = Array.from({ length: 23 }, (_, i) => ({
    priority: 7,
    recentUse: i + 10,
    current: i === 0,
  }));
  const items = [
    ...idle,
    { priority: 3, recentUse: 3 },
    { priority: 1, recentUse: 1 },
    { priority: 3, recentUse: 4 },
  ];
  const result = selectRecentThreads(items, (item) => item);
  expect(result).toHaveLength(21);
  expect(result.slice(0, 4).map((row) => row.recentUse)).toEqual([1, 4, 3, 32]);
  expect(result.at(-1)).toEqual(idle[0]);
});

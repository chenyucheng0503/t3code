import { assert, describe, it } from "vite-plus/test";

import {
  RECENT_THREAD_LIMIT,
  mergeRecentSideChats,
  recentThreadList,
} from "./recentThreadVisits.logic";

const candidates = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ key: `f${index}`, recentUse: index }));

const side = (
  key: string,
  parentKey: string,
  recentUse: number,
  attentionActive = false,
  tabOpen = false,
) => ({ key, parentKey, recentUse, attentionActive, tabOpen });

describe("mergeRecentSideChats", () => {
  const base = { keys: ["a", "b", "c", "fill"], ownCount: 3 };
  const sides = [
    side("shown", "a", 0, true),
    side("bg", "b", 10, true),
    side("bg2", "b", 20, true),
    side("read", "a", 5),
    side("missing-parent", "x", 0),
  ];

  it("promotes background attention, delays the active panel and keeps the backwards target", () => {
    const { keys, ownCount } = mergeRecentSideChats(base, new Map(), sides, false, "shown");
    assert.deepEqual(keys, ["a", "bg2", "bg", "b", "shown", "read", "c", "fill", "missing-parent"]);
    assert.equal(keys[ownCount - 1], "c");
  });

  it("leads with attention when the route is covered or there are no listed threads", () => {
    const covered = mergeRecentSideChats(base, new Map(), sides, true, null);
    assert.deepEqual(covered.keys.slice(0, 4), ["bg2", "bg", "shown", "a"]);
    const alone = mergeRecentSideChats({ keys: [], ownCount: 0 }, new Map(), sides, true, null);
    assert.deepEqual(alone.keys, ["bg2", "bg", "shown", "read", "missing-parent"]);
  });

  it("admits read chats by parent, open tab, or recency when the list is full", () => {
    const fill = candidates(RECENT_THREAD_LIMIT);
    const full = { keys: fill.map((row) => row.key), ownCount: 2 };
    const recency = new Map(fill.map((row) => [row.key, row.recentUse + 10]));
    const { keys } = mergeRecentSideChats(
      full,
      recency,
      [
        side("by-parent", "f1", 1),
        side("by-tab", "outside", 0, false, true),
        side("by-time", "outside", 10),
        side("too-old", "outside", 9),
      ],
      false,
      null,
    );
    assert.equal(keys.length, RECENT_THREAD_LIMIT);
    assert.deepEqual(keys.slice(0, 3), ["f0", "f1", "by-parent"]);
    assert.deepEqual(keys.slice(-2), ["by-time", "by-tab"]);
    assert.notInclude(keys, "too-old");
  });

  it("retains every attention chat even when they alone exceed the limit", () => {
    const attention = candidates(RECENT_THREAD_LIMIT + 4).map((row) =>
      side(row.key, "a", row.recentUse, true),
    );
    const { keys } = mergeRecentSideChats(base, new Map(), attention, false, null);
    assert.equal(keys[0], "a");
    assert.deepEqual(
      keys.slice(1, attention.length + 1),
      attention.toReversed().map((row) => row.key),
    );
  });
});

describe("recentThreadList", () => {
  it("leaves out visited threads that are no longer visible", () => {
    const list = recentThreadList(["c", "b", "a"], new Set(["a", "c", "f0", "f1"]), candidates(2));
    assert.deepEqual(list.keys, ["c", "a", "f1", "f0"]);
    assert.strictEqual(list.ownCount, 2);
  });

  it("fills to the limit by recentUse without duplicating visits", () => {
    const fill = [{ key: "a", recentUse: 1000 }, ...candidates(18)];
    const visible = new Set(["a", "b", ...fill.map((candidate) => candidate.key)]);
    const list = recentThreadList(["b", "a"], visible, fill);
    assert.strictEqual(list.keys.length, RECENT_THREAD_LIMIT);
    assert.deepEqual(
      list.keys.slice(2),
      Array.from({ length: RECENT_THREAD_LIMIT - 2 }, (_, index) => `f${17 - index}`),
    );
  });

  it("never cuts visits and adds no fill past the limit", () => {
    const visits = Array.from({ length: RECENT_THREAD_LIMIT + 1 }, (_, index) => `v${index}`);
    const visible = new Set([...visits, "f0"]);
    const list = recentThreadList(visits, visible, candidates(1));
    assert.deepEqual(list.keys, visits);
    assert.strictEqual(list.ownCount, RECENT_THREAD_LIMIT + 1);
  });
});

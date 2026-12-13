export const RECENT_THREAD_LIMIT = 20;

export interface RecentThreadFillCandidate {
  readonly key: string;
  readonly recentUse: number;
}

interface RecentSideChatCandidate extends RecentThreadFillCandidate {
  readonly parentKey: string;
  readonly attentionActive: boolean;
}

export function selectRecentThreads<T>(
  items: readonly T[],
  recentUse: (item: T) => number,
  needsAttention: (item: T) => boolean,
) {
  const byRecentUse = (a: T, b: T) => recentUse(b) - recentUse(a);
  return items
    .toSorted((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)) || byRecentUse(a, b))
    .slice(0, RECENT_THREAD_LIMIT)
    .sort(byRecentUse);
}

export function mergeRecentSideChats(
  base: ReturnType<typeof recentThreadList>,
  listedRecency: ReadonlyMap<string, number>,
  sideChats: readonly RecentSideChatCandidate[],
  covered: boolean,
  activePanelThreadKey: string | null,
): ReturnType<typeof recentThreadList> {
  if (!sideChats.length) return base;
  const current = covered ? undefined : base.keys[0];
  const mains = Array.from(listedRecency, ([key, recentUse]) => ({ key, recentUse })).filter(
    ({ key }) => key !== current,
  );
  const recent = selectRecentThreads<RecentThreadFillCandidate | RecentSideChatCandidate>(
    [...mains, ...sideChats],
    (item) => item.recentUse,
    (item) => "attentionActive" in item && item.attentionActive,
  ).filter((item): item is RecentSideChatCandidate => "attentionActive" in item);
  const attention = recent.filter((chat) => chat.attentionActive);
  const read = recent.filter((chat) => !chat.attentionActive);
  const keepMains = Math.min(base.keys.length, covered ? 1 : 2);
  if (!attention.length && !read.length) return base;
  const listed = base.keys.slice(
    0,
    Math.max(keepMains, RECENT_THREAD_LIMIT + Number(!covered) - recent.length),
  );
  const visible =
    !covered && listed.length
      ? attention.find((chat) => chat.key === activePanelThreadKey)
      : undefined;
  const background = attention.filter((chat) => chat !== visible).map((chat) => chat.key);
  const keys: string[] = covered || !listed.length ? [...background] : [];
  const after = new Map<string, string[]>();
  const unparented: string[] = [];
  for (const chat of read) {
    if (!listed.includes(chat.parentKey)) {
      unparented.push(chat.key);
      continue;
    }
    const anchor =
      !covered && chat.parentKey === listed[0] ? (listed[1] ?? chat.parentKey) : chat.parentKey;
    const group = after.get(anchor) ?? [];
    group.push(chat.key);
    after.set(anchor, group);
  }
  for (const [i, key] of listed.entries()) {
    keys.push(key);
    if (i === 0 && !covered) keys.push(...background);
    if (visible && i === Math.min(1, listed.length - 1)) keys.push(visible.key);
    keys.push(...(after.get(key) ?? []));
  }
  keys.push(...unparented);
  const keptVisits = Math.min(base.ownCount, listed.length);
  // Backwards opens the oldest retained route visit, even with side chats between visits.
  const ownCount = keptVisits < 2 ? keptVisits : keys.indexOf(listed[keptVisits - 1]!) + 1;
  return { keys, ownCount };
}

/** Visits come first and are never cut; fill candidates top the list up to the limit. */
export function recentThreadList(
  visits: readonly string[],
  visibleKeys: ReadonlySet<string>,
  fill: readonly RecentThreadFillCandidate[],
): { readonly keys: readonly string[]; readonly ownCount: number } {
  const keys = visits.filter((key) => visibleKeys.has(key));
  const ownCount = keys.length;
  const seen = new Set(keys);
  for (const candidate of fill.toSorted((a, b) => b.recentUse - a.recentUse)) {
    if (keys.length >= RECENT_THREAD_LIMIT) break;
    if (seen.has(candidate.key) || !visibleKeys.has(candidate.key)) continue;
    seen.add(candidate.key);
    keys.push(candidate.key);
  }
  return { keys, ownCount };
}

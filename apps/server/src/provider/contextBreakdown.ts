import type {
  OrchestrationV2ContextBreakdownCategory as Category,
  OrchestrationV2ContextBreakdownCategoryKind as Kind,
  OrchestrationV2GetThreadContextBreakdownResult as Result,
} from "@t3tools/contracts/orchestrationV2";

export interface ReportedContext {
  reportedUsedTokens?: number | null;
  reportedMaxTokens?: number | null;
}

const labels: Record<Kind, string> = {
  system_prompt: "System prompt",
  rules: "Rules & AGENTS.md",
  tools: "Tools",
  mcp_tools: "MCP tools",
  skills: "Skills",
  memory: "Memory",
  subagents: "Subagents",
  plugins: "Plugins",
  messages: "Messages & tool history",
  other: "Other",
};

export function estimateTokens(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const character of text) {
    if (character.charCodeAt(0) < 128) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}

export class ContextCategories {
  private readonly groups = new Map<
    Kind,
    { tokens: number; isStatic: boolean; items: Map<string, number> }
  >();

  add(
    kind: Kind,
    tokens: number,
    item?: string,
    isStatic = kind !== "messages" && kind !== "other",
  ) {
    if (!Number.isSafeInteger(tokens) || tokens <= 0) return;
    const group = this.groups.get(kind) ?? {
      tokens: 0,
      isStatic,
      items: new Map<string, number>(),
    };
    group.tokens += tokens;
    group.isStatic &&= isStatic;
    if (item) {
      const name = item.slice(0, 200);
      group.items.set(name, (group.items.get(name) ?? 0) + tokens);
    }
    this.groups.set(kind, group);
  }

  categories(): Category[] {
    return Array.from(this.groups, ([kind, group]) => {
      const items = Array.from(group.items, ([name, tokens]) => ({ name, tokens }));
      const unnamed = group.tokens - items.reduce((sum, item) => sum + item.tokens, 0);
      if (items.length && unnamed > 0) {
        const other = items.find((item) => item.name === "Other");
        if (other) other.tokens += unnamed;
        else items.push({ name: "Other", tokens: unnamed });
      }
      items.sort((a, b) => b.tokens - a.tokens);
      const tail = items.splice(12);
      if (tail.length)
        items.push({
          name: `Other (${tail.length})`,
          tokens: tail.reduce((sum, i) => sum + i.tokens, 0),
        });
      return { kind, label: labels[kind], tokens: group.tokens, isStatic: group.isStatic, items };
    });
  }
}

// Largest remainders keep every displayed subtotal additive after calibration.
export function allocateTokens(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum) return weights.map(() => 0);
  const shares = weights.map((weight) => (weight / sum) * total);
  const result = shares.map(Math.floor);
  const order = shares
    .map((share, i) => ({ i, fraction: share - result[i]! }))
    .sort((a, b) => b.fraction - a.fraction);
  const remainder = total - result.reduce((a, b) => a + b, 0);
  for (const { i } of order.slice(0, remainder)) result[i]!++;
  return result;
}

export function calibratedBreakdown(raw: Result, reported: ReportedContext): Result {
  const total = reported.reportedUsedTokens ?? raw.usedTokens ?? raw.totalCategoryTokens;
  const weights = allocateTokens(
    raw.categories.map((c) => c.tokens),
    total,
  );
  return {
    ...raw,
    usedTokens: total,
    maxTokens: reported.reportedMaxTokens ?? raw.maxTokens ?? null,
    totalCategoryTokens: total,
    categories: raw.categories.map((category, i) => {
      const tokens = weights[i]!;
      const counts = allocateTokens(
        category.items.map((item) => item.tokens),
        tokens,
      );
      return {
        ...category,
        tokens,
        items: category.items
          .map((item, j) => ({ ...item, tokens: counts[j]! }))
          .filter((item) => item.tokens > 0),
      };
    }),
  };
}

export function fingerprint(info: { size: number; mtimeMs: number; ctimeMs: number }) {
  return `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
}

// Browsing historical threads must not retain every visited session for the server's lifetime.
export function cacheEntry<T>(cache: Map<string, T>, key: string, value: T) {
  cache.delete(key);
  if (cache.size >= 128) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

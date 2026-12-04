import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type {
  EnvironmentId,
  ThreadId,
  OrchestrationV2GetThreadContextBreakdownResult as Breakdown,
  OrchestrationV2ContextBreakdownCategoryKind as Kind,
} from "@t3tools/contracts";
import { T, msg, type Msg, useGT, useLocale, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { formatContextTokensK } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { PreviewCard, PreviewCardTrigger, PreviewCardPopup } from "../ui/preview-card";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

const categoryStyles = {
  system_prompt: [msg("System prompt"), "bg-indigo-500"],
  rules: [msg("Rules & AGENTS.md"), "bg-violet-500"],
  tools: [msg("Tools"), "bg-sky-500"],
  mcp_tools: [msg("MCP tools"), "bg-cyan-500"],
  skills: [msg("Skills"), "bg-teal-500"],
  memory: [msg({ context: "agent memory included in the prompt" })`Memory`, "bg-emerald-500"],
  subagents: [msg("Subagents"), "bg-amber-500"],
  plugins: [msg("Plugins"), "bg-orange-500"],
  messages: [msg("Messages & tool history"), "bg-blue-500"],
  other: [msg("Other"), "bg-slate-500"],
} as const satisfies Record<Kind, readonly [string | Msg, string]>;

const itemLabels = new Map<string, string>([
  ["Base instructions", msg("Base instructions")],
  ["Permissions", msg("Permissions")],
  ["Multi-agent", msg("Multi-agent")],
  ["T3 Code instructions", msg("T3 Code instructions")],
  ["Developer instructions", msg("Developer instructions")],
  ["Configuration", msg("Configuration")],
  ["Environment context", msg("Environment context")],
  ["Assistant responses", msg("Assistant responses")],
  ["Assistant messages", msg("Assistant messages")],
  ["User messages", msg("User messages")],
  ["Tool results & user messages", msg("Tool results & user messages")],
  ["System messages", msg("System messages")],
  ["Tool calls", msg("Tool calls")],
  ["Tool results", msg("Tool results")],
  ["Checkpoints", msg("Checkpoints")],
  ["Other steps", msg("Other steps")],
  ["Compacted history", msg("Compacted history")],
  ["Reasoning", msg("Reasoning")],
  ["Skills", msg("Skills")],
  ["Messages", msg("Messages")],
  ["Other", msg("Other")],
]);

export interface ContextPreviewProps {
  usage: ContextWindowSnapshot | null;
  environmentId?: EnvironmentId | null | undefined;
  threadId?: ThreadId | null | undefined;
}

export function ContextWindowPreview({
  trigger,
  children,
  side = "top",
  ...props
}: ContextPreviewProps & {
  trigger: ReactElement;
  children: ReactNode;
  side?: "top" | "left";
}) {
  const [open, setOpen] = useState(false);
  return (
    <PreviewCard open={open} onOpenChange={setOpen}>
      <PreviewCardTrigger
        delay={120}
        closeDelay={180}
        render={trigger}
        onClick={() => setOpen((current) => !current)}
      >
        {children}
      </PreviewCardTrigger>
      <PreviewCardPopup
        align="end"
        side={side}
        sideOffset={side === "left" ? 12 : 8}
        className="w-80 max-w-[calc(100vw-2rem)]"
      >
        {open && <ContextWindowQuery {...props} />}
      </PreviewCardPopup>
    </PreviewCard>
  );
}

function ContextWindowQuery({ usage, environmentId, threadId }: ContextPreviewProps) {
  const query = useEnvironmentQuery<Breakdown, unknown>(
    environmentId != null && threadId != null
      ? orchestrationEnvironment.threadContextBreakdown({ environmentId, input: { threadId } })
      : null,
  );
  const { refresh } = query;
  const previous = useRef(usage?.updatedAt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the open RPC subscription when a new usage report arrives.
  useEffect(() => {
    if (previous.current !== usage?.updatedAt) {
      previous.current = usage?.updatedAt;
      refresh();
    }
  }, [usage?.updatedAt, refresh]);
  return (
    <ContextWindowDetailsCard usage={usage} breakdown={query.data} isPending={query.isPending} />
  );
}

function ContextWindowDetailsCard({
  usage,
  breakdown,
  isPending,
}: {
  usage: ContextWindowSnapshot | null;
  breakdown: Breakdown | null;
  isPending: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const max = usage?.maxTokens || breakdown?.maxTokens || null;
  const used = breakdown?.usedTokens ?? usage?.usedTokens ?? null;
  const percent = max && used !== null ? Math.round((100 * used) / max) : null;
  const remaining = max !== null && used !== null ? Math.max(0, max - used) : null;
  const threshold = usage?.autoCompactThreshold ?? breakdown?.autoCompactThreshold;
  const available = breakdown?.status === "available";
  const ordered = available
    ? Object.keys(categoryStyles).flatMap((kind) =>
        breakdown.categories.filter((c) => c.kind === kind && c.tokens > 0),
      )
    : [];
  const overhead = ordered.reduce((sum, c) => sum + (c.isStatic ? c.tokens : 0), 0);
  const denominator = max ?? used ?? 0;
  const [expanded, setExpanded] = useState<Partial<Record<Kind, boolean>>>({});
  function itemLabel(name: string) {
    if (name === "Memory") return m(categoryStyles.memory[0]);
    const message = itemLabels.get(name);
    if (message) return m(message);
    const count = /^Other \((\d+)\)$/.exec(name)?.[1];
    return count ? gt`Other (${{ count }})` : name;
  }
  const detail = [
    [msg("Input tokens"), usage?.inputTokens],
    [msg("Cached input tokens"), usage?.cachedInputTokens],
    [msg("Output tokens"), usage?.outputTokens],
    [msg("Reasoning tokens"), usage?.reasoningOutputTokens],
  ] as const;
  return (
    <div className="max-h-[min(70vh,var(--available-height))] space-y-3 overflow-y-auto p-3 text-xs tabular-nums">
      <header>
        <div className="flex items-center justify-between gap-2">
          <strong className="text-sm">
            <T>Context window</T>
          </strong>
          {percent !== null && (
            <span
              className={cn(
                "rounded-full px-2 py-0.5 font-medium",
                percent >= 90
                  ? "bg-error/15 text-error-foreground"
                  : percent >= 80
                    ? "bg-warning/15 text-warning-foreground"
                    : "bg-muted text-muted-foreground",
              )}
            >{gt`${{ percent }}% used`}</span>
          )}
        </div>
        {breakdown?.model && (
          <div className="truncate text-muted-foreground">{breakdown.model}</div>
        )}
      </header>
      {used !== null && (
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <strong>
              {max !== null
                ? `${formatContextTokensK(used)} / ${formatContextTokensK(max)}`
                : gt`${{ usedTokens: formatContextTokensK(used) }} tokens used`}
            </strong>
            {remaining !== null && (
              <span className="text-muted-foreground">
                {gt`${{ remaining: formatContextTokensK(remaining) }} remaining`}
              </span>
            )}
          </div>
          <div
            className="relative mt-2 flex h-2 overflow-hidden rounded-full bg-muted"
            aria-hidden="true"
          >
            {ordered.length ? (
              ordered.map((c) => (
                <div
                  key={c.kind}
                  data-context-category={c.kind}
                  className={categoryStyles[c.kind][1]}
                  style={{ width: `${(100 * c.tokens) / Math.max(denominator, used, 1)}%` }}
                />
              ))
            ) : (
              <div
                className="bg-foreground/60"
                style={{ width: `${Math.min(100, percent ?? 0)}%` }}
              />
            )}
            {threshold != null && max && threshold > 0 && threshold < max && (
              <span
                className="absolute inset-y-0 w-px bg-foreground"
                style={{ left: `${(100 * threshold) / max}%` }}
              />
            )}
          </div>
        </div>
      )}
      {overhead > 0 && (
        <div className="rounded-md bg-muted/65 px-2 py-1.5">
          {max
            ? gt`Fixed overhead: ${{ tokens: formatContextTokensK(overhead) }} · ${{ percent: ((overhead / max) * 100).toLocaleString(locale, { maximumFractionDigits: 1 }) }}% of window`
            : gt`Fixed overhead: ${{ tokens: formatContextTokensK(overhead) }} · ${{ percent: ((overhead / Math.max(1, denominator)) * 100).toLocaleString(locale, { maximumFractionDigits: 1 }) }}% of used`}
        </div>
      )}
      {ordered.length > 0 && (
        <div>
          {ordered.map((c) => {
            const [label, color] = categoryStyles[c.kind];
            const row = (
              <>
                <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-sm", color)} />
                <span className="grow text-start">{m(label)}</span>
                <span>{formatContextTokensK(c.tokens)}</span>
                <span className="w-10 text-end text-muted-foreground">
                  {((c.tokens / Math.max(1, denominator)) * 100).toLocaleString(locale, {
                    maximumFractionDigits: 1,
                  })}
                  %
                </span>
              </>
            );
            return (
              <div key={c.kind}>
                {c.items.length ? (
                  <button
                    type="button"
                    aria-expanded={!!expanded[c.kind]}
                    className="flex w-full items-center gap-2 rounded px-1 py-1 text-start hover:bg-accent"
                    onClick={() => setExpanded({ ...expanded, [c.kind]: !expanded[c.kind] })}
                  >
                    {row}
                    <ChevronRightIcon className={cn("size-3", expanded[c.kind] && "rotate-90")} />
                  </button>
                ) : (
                  <div className="flex items-center gap-2 py-1 pr-6 pl-1">{row}</div>
                )}
                {expanded[c.kind] && (
                  <ul className="ml-2 space-y-0.5 border-l py-1 pr-1 pl-3 text-muted-foreground">
                    {c.items.map((i) => (
                      <li key={i.name} className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 break-words">{itemLabel(i.name)}</span>
                        <span>{formatContextTokensK(i.tokens)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!available &&
        (isPending && breakdown === null ? (
          <p className="text-muted-foreground">
            <T>Loading context breakdown…</T>
          </p>
        ) : (
          <div className="space-y-1">
            {detail.map(
              ([label, tokens]) =>
                tokens != null && (
                  <div key={label} className="flex justify-between">
                    <span>{m(label)}</span>
                    <span>{formatContextTokensK(tokens)}</span>
                  </div>
                ),
            )}
            {used === null && breakdown?.status !== "unsupported" && (
              <p className="text-muted-foreground">{gt`Usage unavailable`}</p>
            )}
            {breakdown?.status === "unsupported" && (
              <p className="text-muted-foreground">
                <T>Detailed breakdown is unavailable for this provider</T>
              </p>
            )}
          </div>
        ))}
      {(available || (threshold != null && threshold > 0)) && (
        <footer className="space-y-0.5 border-t pt-2 text-muted-foreground">
          {threshold != null && threshold > 0 && (
            <div>{formatContextWindowCompactionMessage(threshold, m)}</div>
          )}
          {available && (
            <div>
              {breakdown.source === "native"
                ? gt`Native provider breakdown`
                : gt`Estimated from session history`}
            </div>
          )}
        </footer>
      )}
    </div>
  );
}

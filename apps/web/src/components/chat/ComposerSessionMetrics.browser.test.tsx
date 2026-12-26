import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadSessionMetrics } from "@t3tools/client-runtime/state/session-metrics";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2GetThreadContextBreakdownResult as Breakdown } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { orchestrationEnvironment } from "../../state/orchestration";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerSessionMetrics } from "./ComposerSessionMetrics";
import { measureRestingComposerControls } from "./restingComposerControlsMeasurement";
import "~/index.css";

const metrics: ThreadSessionMetrics = {
  tps: 124.7,
  tpsDurationMs: 10000,
  tpsOutputTokens: 1247,
  tpsSource: "generation",
  tpsTurns: [
    { ordinal: 1, tps: 204.2, outputTokens: 1021, durationMs: 5000 },
    { ordinal: 2, tps: 45.2, outputTokens: 226, durationMs: 5000 },
  ],
  cacheTurns: [
    { ordinal: 1, hitRate: 99.8, inputTokens: 500, cachedInputTokens: 499 },
    { ordinal: 2, hitRate: 90, inputTokens: 500, cachedInputTokens: 450 },
  ],
  latestTurnTps: 45.2,
  cacheHitRate: 94.9,
  cachedInputTokens: 949,
  cacheInputTokens: 1000,
  latestTurnCacheHitRate: 90,
  turnCount: 2,
};

function context(usedTokens: number, maxTokens: number | null) {
  return deriveLatestContextWindowSnapshot([], {
    usedTokens,
    maxTokens,
    updatedAt: "2026-10-01T00:00:00Z",
    autoCompactThreshold: 9000,
  });
}

it("omits empty metrics and uses a dashed ring for an unknown limit", async () => {
  await using screen = await render(
    <ComposerSessionMetrics contextWindow={null} sessionMetrics={null} size="sm" />,
  );
  expect(screen.container.querySelector("[data-composer-session-metrics]")).toBeNull();
  for (const [tokens, tone] of [
    [7900, "stroke-foreground/75"],
    [8000, "stroke-warning"],
    [9000, "stroke-error"],
  ] as const) {
    await screen.rerender(
      <ComposerSessionMetrics
        contextWindow={context(tokens, 10000)}
        sessionMetrics={null}
        size="sm"
      />,
    );
    expect(screen.container.querySelector("circle:last-child")?.classList.contains(tone)).toBe(
      true,
    );
  }
  await screen.rerender(
    <ComposerSessionMetrics contextWindow={context(12000, null)} sessionMetrics={null} size="sm" />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Context: 12k tokens used" }))
    .toBeVisible();
  expect(
    screen.container.querySelector("circle:last-child")?.getAttribute("stroke-dasharray"),
  ).toBe("3 2.5");
});

it("places stats before context, exposes per-turn charts, and reclaims stats width on phones", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1024, 768);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await using screen = await render(
    <div className="flex items-center gap-1">
      <ComposerSessionMetrics
        contextWindow={context(8500, 10000)}
        sessionMetrics={metrics}
        size="sm"
      />
      <button type="button" data-chat-provider-model-picker className="w-16 min-w-10">
        Model
      </button>
    </div>,
  );
  const controls = screen.container.querySelector("div")!;
  const group = controls.querySelector<HTMLElement>("[data-composer-session-metrics]")!;
  const buttons = group.querySelectorAll("button");
  expect(buttons[0]?.dataset.composerSessionStats).toBe("true");
  expect(buttons[1]?.dataset.composerContextRing).toBe("true");
  const stats = screen.getByRole("button", { name: /125 t\/s.*Cache 95%/ });
  await userEvent.hover(stats);
  for (const line of [
    "Output speed",
    "124.7 tok/s",
    "1.2k tokens",
    "10 s",
    "45.2 tok/s",
    "Cached",
    "Uncached",
    "Latest: 90.0%",
  ]) {
    await expect.element(page.getByText(line, { exact: true })).toBeVisible();
  }
  for (const name of ["tps-chart", "cache-chart", "cache-bar"]) {
    expect(document.querySelector("[data-session-" + name + "]")).toBeTruthy();
  }
  const speedPoint = page.getByRole("img", { name: /^#1 · 204.2/ });
  await userEvent.hover(speedPoint);
  await expect
    .element(page.getByText("#1 · 204.2 tok/s · 1k tokens · 5 s", { exact: true }))
    .toBeVisible();
  const cachePoint = page.getByRole("img", { name: "#1 · 99.8% cached" });
  (cachePoint.element() as SVGElement).focus();
  await expect.element(page.getByText("#1 · 99.8% cached", { exact: true })).toBeVisible();
  const ring = screen.getByRole("button", { name: "Context: 85% used" });
  await userEvent.hover(ring);
  for (const line of [
    "8.5k / 10k",
    "1.5k remaining",
    "Compacts automatically at about 9k tokens.",
  ]) {
    await expect.element(page.getByText(line, { exact: true })).toBeVisible();
  }
  const desktop = measureRestingComposerControls(controls)!;
  const desktopWidth = group.getBoundingClientRect().width;
  const picker = controls.querySelector<HTMLElement>("[data-chat-provider-model-picker]")!;
  expect(desktop.naturalFixedWidth).toBe(
    picker.getBoundingClientRect().width + desktopWidth + desktop.gap,
  );
  expect(desktop.minimumFixedWidth).toBe(
    parseFloat(getComputedStyle(picker).minWidth) + desktopWidth + desktop.gap,
  );
  await page.viewport(390, 700);
  await expect.element(page.elementLocator(buttons[0]!)).not.toBeVisible();
  await expect.element(ring).toBeVisible();
  const mobile = measureRestingComposerControls(controls)!;
  const reclaimed = desktopWidth - group.getBoundingClientRect().width;
  expect(reclaimed).toBeGreaterThan(0);
  expect(desktop.minimumFixedWidth - mobile.minimumFixedWidth).toBe(reclaimed);
  expect(desktop.naturalFixedWidth - mobile.naturalFixedWidth).toBe(reclaimed);
});

it("renders Cache on the Chinese stats button and localizes its detailed rate", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1024, 768);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await using screen = await render(
    <ComposerSessionMetrics
      contextWindow={null}
      sessionMetrics={{ ...metrics, tpsTurns: metrics.tpsTurns?.slice(-1) ?? [], cacheTurns: [] }}
      size="sm"
    />,
    { locale: "zh" },
  );
  const stats = screen.getByRole("button", { name: /Cache 95%/ });
  await stats.click();
  await expect.element(page.getByRole("heading", { name: /缓存命中率.*94.9%/ })).toBeVisible();
  await expect.element(page.getByText("最近一轮：90.0%")).toBeVisible();
  expect(document.querySelector("[data-session-tps-gauge]")).toBeTruthy();
  expect(document.querySelector("[data-session-cache-chart]")).toBeNull();
  await stats.click();
  await expect.element(page.getByText("最近一轮：90.0%")).not.toBeInTheDocument();
});

const target = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const categories: Breakdown["categories"] = (
  ["system_prompt", "rules", "tools", "mcp_tools", "messages"] as const
).map((kind) => ({
  kind,
  label: kind,
  tokens: 20_000,
  isStatic: kind !== "messages",
  items: [{ name: kind === "rules" ? "AGENTS.md" : kind, tokens: 20_000 }],
}));

it("loads on hover, expands categories and uses the native limit when the ring has none", async () => {
  const result: Breakdown = {
    status: "available",
    source: "native",
    maxTokens: 1_048_576,
    totalCategoryTokens: 100_000,
    categories,
  };
  const fetch = vi
    .fn()
    .mockReturnValueOnce(result)
    .mockReturnValue({ ...result, usedTokens: 125_000 });
  using read = vi
    .spyOn(orchestrationEnvironment, "threadContextBreakdown")
    .mockReturnValue(Atom.make(() => AsyncResult.success<Breakdown>(fetch())));
  await using screen = await render(
    <ComposerSessionMetrics
      {...target}
      contextWindow={context(100_000, null)}
      sessionMetrics={null}
      size="xs"
    />,
  );
  expect(read).not.toHaveBeenCalled();
  await userEvent.hover(screen.getByRole("button", { name: "Context: 100k tokens used" }));
  await expect.element(page.getByText("100k / 1049k", { exact: true })).toBeVisible();
  expect(read).toHaveBeenCalledWith({
    environmentId: target.environmentId,
    input: { threadId: target.threadId },
  });
  await expect.element(page.getByText("949k remaining", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Fixed overhead: 80k · 7.6% of window")).toBeVisible();
  for (const label of [
    "System prompt",
    "Rules & AGENTS.md",
    "Tools",
    "MCP tools",
    "Messages & tool history",
  ]) {
    await expect.element(page.getByText(label, { exact: true })).toBeVisible();
  }
  expect(document.querySelectorAll("[data-context-category]")).toHaveLength(5);
  const rules = page.getByRole("button", { name: /Rules & AGENTS.md/ });
  await rules.click();
  await expect.element(page.getByText("AGENTS.md", { exact: true })).toBeVisible();
  await expect.element(page.getByText("20k", { exact: true }).first()).toBeVisible();
  await rules.click();
  await expect.element(page.getByText("AGENTS.md", { exact: true })).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  await screen.rerender(
    <ComposerSessionMetrics
      {...target}
      sessionMetrics={null}
      size="xs"
      contextWindow={{ ...context(125_000, null)!, updatedAt: "2026-10-01T02:00:00Z" }}
    />,
  );
  await expect.element(page.getByText("125k / 1049k", { exact: true })).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("opens a historical thread with no projected counters and renders its session usage in Chinese", async () => {
  const result: Breakdown = {
    status: "available",
    source: "estimated",
    usedTokens: 57_300,
    maxTokens: 258_400,
    categories,
    totalCategoryTokens: 100_000,
  };
  using read = vi
    .spyOn(orchestrationEnvironment, "threadContextBreakdown")
    .mockReturnValue(Atom.make(AsyncResult.success(result)));
  await using screen = await render(
    <ComposerSessionMetrics {...target} contextWindow={null} sessionMetrics={null} size="sm" />,
    { locale: "zh" },
  );
  expect(read).not.toHaveBeenCalled();
  await userEvent.hover(screen.getByRole("button"));
  await expect.element(page.getByText("57.3k / 258k", { exact: true })).toBeVisible();
  await expect.element(page.getByText("规则与 AGENTS.md", { exact: true })).toBeVisible();
  await expect.element(page.getByText("根据会话历史估算", { exact: true })).toBeVisible();
  await expect.element(page.getByText("剩余 201k", { exact: true })).toBeVisible();
});

it.each(["unsupported", "unavailable"] as const)(
  "opens the shared Chinese context card from thread details when %s",
  async (status) => {
    using _read = vi
      .spyOn(orchestrationEnvironment, "threadContextBreakdown")
      .mockReturnValue(
        Atom.make(
          AsyncResult.success<Breakdown>({ status, categories: [], totalCategoryTokens: 0 }),
        ),
      );
    await using screen = await render(
      <ThreadDetailsContext
        {...target}
        usage={{ ...context(12_000, 200_000)!, inputTokens: 8500 }}
      />,
      { locale: "zh" },
    );
    await userEvent.hover(screen.getByRole("button"));
    await expect.element(page.getByText("上下文窗口", { exact: true }).last()).toBeVisible();
    await expect.element(page.getByText("输入 Token", { exact: true })).toBeVisible();
    await expect.element(page.getByText("8.5k", { exact: true })).toBeVisible();
    const note = page.getByText("此提供方暂不支持上下文用量明细");
    if (status === "unsupported") await expect.element(note).toBeVisible();
    else await expect.element(note).not.toBeInTheDocument();
  },
);

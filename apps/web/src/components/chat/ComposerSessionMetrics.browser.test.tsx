import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadSessionMetrics } from "@t3tools/client-runtime/state/session-metrics";
import { expect, it } from "vite-plus/test";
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

it("places stats before context, exposes tooltip details, and reclaims stats width on phones", async () => {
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
  const tooltip = page.getByRole("tooltip");
  for (const line of [
    "Output speed: 124.7 tok/s",
    "1.2k output tokens in 10 s",
    "Latest turn: 45.2 tok/s",
    "Cache hit rate: 94.9%",
    "949 of 1k input tokens cached",
    "Latest turn: 90.0% cached",
  ]) {
    await expect.element(tooltip.getByText(line, { exact: true })).toBeVisible();
  }
  const ring = screen.getByRole("button", { name: "Context: 85% used" });
  await userEvent.hover(ring);
  for (const line of [
    "8,500 of 10,000 tokens",
    "1,500 tokens remaining",
    "Compacts automatically at about 9,000 tokens.",
  ]) {
    await expect.element(tooltip.getByText(line, { exact: true })).toBeVisible();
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
    <ComposerSessionMetrics contextWindow={null} sessionMetrics={metrics} size="sm" />,
    { locale: "zh" },
  );
  const stats = screen.getByRole("button", { name: /Cache 95%/ });
  await userEvent.hover(stats);
  await expect
    .element(page.getByRole("tooltip").getByText("缓存命中率：94.9%", { exact: true }))
    .toBeVisible();
});

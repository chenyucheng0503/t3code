import { ProviderDriverKind } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  pointerMoved,
  prismPalette,
  switchedPrismModel,
  withinPrismRange,
} from "./composerPrismGlow.logic";

it("uses the shortest distance to the rectangle, including outside corners", () => {
  const rect = { left: 20, top: 40, right: 300, bottom: 120 };
  expect(withinPrismRange(rect, { x: 100, y: 60 })).toBe(true);
  expect(withinPrismRange(rect, { x: -220, y: 60 })).toBe(true);
  expect(withinPrismRange(rect, { x: -220, y: 39 })).toBe(false);
});

it("ignores jitter below half a CSS pixel", () => {
  const point = { x: 50, y: 40 };
  expect(pointerMoved(null, point)).toBe(true);
  expect(pointerMoved(point, { x: 50.25, y: 40.25 })).toBe(false);
  expect(pointerMoved(point, { x: 50, y: 40.5 })).toBe(true);
});

it("uses the destination driver's brand colors, including a spectrum for other drivers", () => {
  for (const [driver, colors] of [
    ["antigravity", "#4285f4, #38bdf8, #ffffff"],
    ["claudeAgent", "#e87954, #f59e0b, #fde68a"],
    ["codex", "#cbd5e1, #94a3b8, #ffffff"],
    ["custom", "#4285f4, #9b72cb, #ea4335, #fbbc04"],
  ] as const) {
    expect(prismPalette(ProviderDriverKind.make(driver))).toContain(colors);
  }
});

it("flashes only for a new provider or model in the same draft", () => {
  const current = { draftKey: "a", provider: ProviderDriverKind.make("codex"), model: "mini" };
  expect(switchedPrismModel(null, current)).toBe(false);
  expect(switchedPrismModel(current, current)).toBe(false);
  expect(switchedPrismModel(current, { ...current, model: "other" })).toBe(true);
  expect(
    switchedPrismModel(current, { ...current, provider: ProviderDriverKind.make("custom") }),
  ).toBe(true);
  expect(switchedPrismModel(current, { ...current, draftKey: "b", model: "other" })).toBe(false);
});

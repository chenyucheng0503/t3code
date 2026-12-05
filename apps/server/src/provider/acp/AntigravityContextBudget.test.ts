import { expect, it } from "vite-plus/test";
import {
  antigravityContextBudget,
  applyAntigravityContextBudget,
} from "./AntigravityContextBudget.ts";

it.each([
  [undefined, undefined, 1048576, 1048576, null],
  ["512000", undefined, undefined, 512000, 460800],
  [undefined, "460800", undefined, null, 460800],
  ["512000", "460800", 1048576, 512000, 460800],
  ["512000", undefined, 200001, 200001, 180000],
  ["512000", "460800", 200001, 200001, 460800],
] as const)(
  "resolves %s / %s against %s",
  (window, threshold, reported, maxTokens, autoCompactThreshold) => {
    expect(antigravityContextBudget(window, threshold, reported)).toEqual({
      maxTokens,
      autoCompactThreshold,
    });
  },
);
it("retains usage above the soft window", () => {
  expect(
    applyAntigravityContextBudget({ usedTokens: 700000, maxTokens: 1048576 }, "512000"),
  ).toEqual({ usedTokens: 700000, maxTokens: 512000, autoCompactThreshold: 460800 });
});

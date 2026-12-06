import { expect, it } from "vite-plus/test";
import { shouldShowComposerPrism } from "./composerPrismGlow.logic";

const running = {
  enabled: true,
  frameClassName: undefined,
  runtimeStatus: "running",
  pendingApprovals: 0,
  pendingUserInputs: 0,
} as const;

it("lights an active run with no blocking requests", () => {
  expect(shouldShowComposerPrism(running)).toBe(true);
});

it.each([
  undefined,
  "idle",
  "preparing",
  "queued",
  "starting",
  "waiting",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
] as const)("remains dark for runtime status %s", (runtimeStatus) =>
  expect(shouldShowComposerPrism({ ...running, runtimeStatus })).toBe(false),
);

it.each([
  { enabled: false },
  { frameClassName: "ultrathink-frame" },
  { pendingApprovals: 1 },
  { pendingUserInputs: 1 },
])("suppresses an active run with %o", (override) => {
  expect(shouldShowComposerPrism({ ...running, ...override })).toBe(false);
});

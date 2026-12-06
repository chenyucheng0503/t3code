import type { ThreadStructureRuntime } from "@t3tools/client-runtime/state/shell";

export function shouldShowComposerPrism(input: {
  enabled: boolean;
  frameClassName: string | undefined;
  runtimeStatus: ThreadStructureRuntime["status"] | undefined;
  pendingApprovals: number;
  pendingUserInputs: number;
}) {
  return (
    input.enabled &&
    input.frameClassName !== "ultrathink-frame" &&
    input.runtimeStatus === "running" &&
    input.pendingApprovals === 0 &&
    input.pendingUserInputs === 0
  );
}

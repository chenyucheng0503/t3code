import { useAtomValue } from "@effect/atom-react";
import { isArkCodexProviderInstance } from "@t3tools/client-runtime/state/provider-instance-display";
import { estimateTurnCost, turnCostModel } from "@t3tools/client-runtime/state/session-metrics";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import { useEnvironmentQueryData } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function AssistantTurnCost({
  environmentId,
  projectedItem,
}: {
  environmentId: EnvironmentId;
  projectedItem: Pick<OrchestrationV2ProjectedTurnItem, "sourceThreadId" | "sourceItemId">;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { providerTurn, providerThread, run } = useV2ItemSupport({
    environmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const instanceId = providerThread?.providerInstanceId ?? run?.providerInstanceId;
  const driver = providerThread?.driver;
  const priceKind = useAtomValue(serverEnvironment.configValueAtom(environmentId), (config) => {
    if (!config?.environment.capabilities.modelTokenPrices || instanceId === undefined) return null;
    const provider = config.providers.find((entry) => entry.instanceId === instanceId);
    const instance = config.settings.providerInstances[instanceId];
    const binary = instance?.config;
    const binaryPath =
      binary && typeof binary === "object" && "binaryPath" in binary
        ? binary.binaryPath
        : undefined;
    const kind = driver ?? provider?.driver ?? instance?.driver;
    const ark =
      (kind === "codex" &&
        (isArkCodexProviderInstance({
          driverKind: kind,
          instanceId,
          displayName: provider?.displayName ?? instance?.displayName,
        }) ||
          (typeof binaryPath === "string" && /(?:^|[/\\])ark-codex$/.test(binaryPath)))) ||
      (kind === "claudeAgent" &&
        provider?.usageLimits?.windows.some((window) => window.id === "agent-plan"));
    return ark ? "agentPlan" : "list";
  });
  const usage = providerTurn?.turnTokenUsage;
  const model = turnCostModel(
    providerTurn,
    run?.providerInstanceId === instanceId ? run?.modelSelection.model : undefined,
  );
  const tier = run?.modelSelection.options?.find((option) => option.id === "serviceTier")?.value;
  const price = useEnvironmentQueryData(
    model && priceKind
      ? serverEnvironment.modelTokenPrice({
          environmentId,
          input: {
            model,
            agentPlan: priceKind === "agentPlan",
            speed:
              tier === "ultrafast"
                ? "ultrafast"
                : tier === "priority" || tier === "fast"
                  ? "fast"
                  : "standard",
          },
        })
      : null,
  );
  if (!usage || !price || !model) return null;
  const cost = estimateTurnCost(usage, price);
  if (cost === null) return null;
  const belowCent = cost > 0 && cost < 0.01;
  const amount = formatUsd(belowCent ? 0.01 : cost, locale);
  const source =
    price.source === "agentPlan"
      ? "Agent Plan"
      : price.source === "custom"
        ? gt`Custom price`
        : gt`List price`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-turn-cost=""
          className="text-xs text-muted-foreground whitespace-nowrap tabular-nums"
        />
      }
      label={gt`Main agent estimate · ${{ model }} · ${{ source }}`}
    >
      {belowCent ? `<${amount}` : gt`About ${{ amount }}`}
    </SharedTooltipTrigger>
  );
}

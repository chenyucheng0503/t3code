import { mSource, msg } from "gt-react";
import { HourglassIcon } from "lucide-react";

import type { OrchestrationV2ProviderQueueStatus } from "@t3tools/contracts/orchestrationV2";
import type { MessageResolver } from "../../i18n/messages";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/**
 * Provider queue states that mean the run is waiting for backend capacity.
 * TRAE reports these on `session_info_update._meta.trae.queueStatus`.
 */
const ACTIVE_QUEUE_STATES: ReadonlySet<string> = new Set([
  "queued",
  "waiting",
  "context_compaction",
  "model_quota_low_priority",
]);

export function isActiveProviderQueueStatus(
  queueStatus: OrchestrationV2ProviderQueueStatus | null | undefined,
): queueStatus is OrchestrationV2ProviderQueueStatus {
  return queueStatus != null && ACTIVE_QUEUE_STATES.has(queueStatus.state);
}

/** Shown while the provider (e.g. TRAE Astra) holds the run in a backend queue. */
export function providerQueueStatusBannerItem(
  queueStatus: OrchestrationV2ProviderQueueStatus,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const position = queueStatus.position ?? null;
  return {
    id: "provider-queue-status",
    variant: "info",
    icon: <HourglassIcon />,
    title:
      position === null
        ? resolve(msg`Waiting in provider queue`)
        : resolve(msg`Queue position ${{ position: String(position) }}`),
    ...(queueStatus.message ? { description: queueStatus.message } : {}),
  };
}

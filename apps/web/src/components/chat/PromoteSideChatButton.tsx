import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { sideChatPromotionBlocker } from "@t3tools/contracts/orchestrationV2";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { usePromoteSideChat } from "../../hooks/usePromoteSideChat";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function PromoteSideChatButton({
  threadRef,
  onPromoted,
}: {
  threadRef: ScopedThreadRef;
  onPromoted?: () => void;
}) {
  const gt = useGT();
  const { supported, promote } = usePromoteSideChat(threadRef.environmentId);
  const shell = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const [pending, setPending] = useState(false);
  if (!supported || shell?.lineage.sideChat !== true) return null;
  const blocker =
    !projection || shell.deletedAt !== null || shell.archivedAt !== null
      ? "unavailable"
      : sideChatPromotionBlocker(
          projection,
          threadRef.threadId,
          shell.latestUserMessageAt !== null,
        );
  const disabled = pending || blocker !== null;
  const label =
    blocker === "empty"
      ? gt`Available after the first message.`
      : blocker === "handoff"
        ? gt`Wait for the initial context to be delivered.`
        : blocker === "busy"
          ? gt`Available after this turn finishes.`
          : blocker === "unavailable"
            ? gt`Side chat unavailable.`
            : gt`Show this conversation in the project thread list.`;
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={label}
      render={
        <Button
          variant="ghost"
          size="xs"
          aria-disabled={disabled || undefined}
          onClick={async () => {
            if (disabled) return;
            setPending(true);
            const synced = await promote(threadRef).finally(() => setPending(false));
            if (synced) onPromoted?.();
          }}
        >
          <T>Promote to thread</T>
        </Button>
      }
    />
  );
}

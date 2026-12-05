import type { ServerProvider } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { useGT, useLocale } from "gt-react";
import { useId } from "react";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipProvider, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function ComposerAntigravityQuota({
  provider,
  model,
  multiple,
  size,
}: {
  provider: Pick<ServerProvider, "driver" | "usageLimits"> | undefined;
  model: string;
  multiple: boolean;
  size: "sm" | "xs";
}) {
  const gt = useGT();
  const locale = useLocale();
  const tooltipId = useId();
  const limits = provider?.usageLimits;
  if (multiple || provider?.driver !== "antigravity" || !limits || limits.unavailable) return null;
  const matching = limits.windows.filter((window) => window.modelIds?.includes(model));
  const weekly = matching.find((window) => window.kind === "weekly");
  if (!weekly) return null;
  const session = matching.find((window) => window.kind === "session");
  const percent = remainingPercent(weekly);
  const date = (iso: string) =>
    new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const weeklyText = gt`7d ${{ percent }}% left`;
  return (
    <TooltipProvider delay={150}>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-describedby={tooltipId}
              className={cn(
                "inline-flex shrink-0 items-center rounded-(--control-radius) px-1.5 text-xs font-medium whitespace-nowrap tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                size === "sm" ? "h-7" : "h-6",
                percent <= 5
                  ? "text-destructive"
                  : percent <= 20
                    ? "text-warning"
                    : "text-muted-foreground",
              )}
            />
          }
        >
          {weeklyText}
        </TooltipTrigger>
        <TooltipPopup role="tooltip" id={tooltipId} side="top">
          <div className="flex flex-col gap-0.5 tabular-nums">
            <strong>{weekly.id === "gemini-weekly" ? gt`Gemini Models` : gt`Claude / GPT`}</strong>
            <span>{weeklyText}</span>
            {weekly.resetsAt && <span>{gt`Resets ${{ time: date(weekly.resetsAt) }}`}</span>}
            {session && <span>{gt`5h ${{ percent: remainingPercent(session) }}% left`}</span>}
            {session?.resetsAt && <span>{gt`Resets ${{ time: date(session.resetsAt) }}`}</span>}
            <span>{gt`Last checked ${{ time: date(limits.checkedAt) }}`}</span>
          </div>
        </TooltipPopup>
      </Tooltip>
    </TooltipProvider>
  );
}

import { useState, type ReactNode, type ReactElement } from "react";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";

export function ComposerMetricPreview({
  trigger,
  children,
  details,
  side = "top",
}: {
  trigger: ReactElement;
  children: ReactNode;
  details: ReactNode;
  side?: "top" | "left";
}) {
  const [open, setOpen] = useState(false);
  return (
    <PreviewCard open={open} onOpenChange={setOpen}>
      <PreviewCardTrigger
        delay={120}
        closeDelay={180}
        render={trigger}
        onClick={() => setOpen((current) => !current)}
      >
        {children}
      </PreviewCardTrigger>
      <PreviewCardPopup
        align="end"
        side={side}
        sideOffset={side === "left" ? 12 : 8}
        className="w-80 max-w-[calc(100vw-2rem)]"
      >
        {open && details}
      </PreviewCardPopup>
    </PreviewCard>
  );
}

export function MetricRing({ percent, tone }: { percent: number; tone: string }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <svg
      aria-hidden="true"
      className="size-4 shrink-0 -rotate-90"
      viewBox="0 0 18 18"
      fill="none"
      strokeWidth="2"
    >
      <circle cx="9" cy="9" r={6.5} className="stroke-muted-foreground/22" />
      {clamped > 0 && (
        <circle
          cx="9"
          cy="9"
          r={6.5}
          pathLength="100"
          strokeDasharray="100"
          strokeDashoffset={100 - clamped}
          strokeLinecap="round"
          className={tone}
        />
      )}
    </svg>
  );
}

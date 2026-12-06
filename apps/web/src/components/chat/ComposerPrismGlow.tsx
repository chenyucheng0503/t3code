import { useEffect, useRef, type CSSProperties } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import {
  pointerMoved,
  prismPalette,
  switchedPrismModel,
  withinPrismRange,
  type PrismSelection,
} from "./composerPrismGlow.logic";

function trackPointer(node: HTMLElement) {
  let previous: { x: number; y: number } | null = null;
  let latest = { x: 0, y: 0 };
  let frame: number | null = null;

  function paint() {
    frame = null;
    if (!pointerMoved(previous, latest)) return;
    previous = latest;
    const rect = node.getBoundingClientRect();
    if (!withinPrismRange(rect, latest)) {
      delete node.dataset.prismActive;
      return;
    }
    node.style.setProperty("--composer-prism-px", `${latest.x - rect.left}px`);
    node.style.setProperty("--composer-prism-py", `${latest.y - rect.top}px`);
    node.dataset.prismActive = "true";
  }
  function move(event: PointerEvent) {
    latest = { x: event.clientX, y: event.clientY };
    if (frame === null && pointerMoved(previous, latest)) frame = requestAnimationFrame(paint);
  }
  function deactivate() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    previous = null;
    delete node.dataset.prismActive;
  }
  const controller = new AbortController();
  const options = { passive: true, signal: controller.signal };
  window.addEventListener("pointermove", move, options);
  document.documentElement.addEventListener("pointerleave", deactivate, options);
  window.addEventListener("blur", deactivate, options);
  return () => {
    controller.abort();
    deactivate();
  };
}

function PrismRim({ draftKey, provider, model }: PrismSelection) {
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const rim = useRef<HTMLDivElement>(null);
  const previous = useRef<PrismSelection | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to pointer events only while the mounted rim can animate.
  useEffect(() => {
    if (rim.current && !reducedMotion) return trackPointer(rim.current);
  }, [reducedMotion]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Arm and clear the DOM sheen and its expiry timer for this selection.
  useEffect(() => {
    const selection = { draftKey, provider, model };
    const switched = switchedPrismModel(previous.current, selection);
    previous.current = selection;
    const node = rim.current;
    if (!switched || reducedMotion || !node) return;
    node.dataset.prismFlash = "true";
    const clear = () => {
      delete node.dataset.prismFlash;
    };
    const timer = window.setTimeout(clear, 480);
    return () => {
      window.clearTimeout(timer);
      clear();
    };
  }, [draftKey, provider, model, reducedMotion]);
  return (
    <div
      aria-hidden="true"
      ref={rim}
      className="composer-prism pointer-events-none absolute -inset-px z-25 rounded-[inherit] transition-shadow duration-180 [*:focus-within>&]:shadow-sm [*:focus-within>&]:shadow-ring/10 [*:focus-within>&]:inset-ring [*:focus-within>&]:inset-ring-ring/15 motion-reduce:transition-none"
      style={{ "--composer-prism-brand": prismPalette(provider) } as CSSProperties}
    >
      <span
        key={JSON.stringify([provider, model])}
        className="composer-prism-sheen absolute inset-0 rounded-[inherit] opacity-0"
      />
    </div>
  );
}

export function ComposerPrismGlow({
  enabled,
  ...selection
}: PrismSelection & { enabled: boolean }) {
  return enabled ? <PrismRim {...selection} /> : null;
}

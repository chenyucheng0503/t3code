import type { ProviderDriverKind } from "@t3tools/contracts";

type Point = { x: number; y: number };

export function pointerMoved(previous: Point | null, next: Point) {
  return !previous || Math.hypot(next.x - previous.x, next.y - previous.y) >= 0.5;
}

export function withinPrismRange(
  rect: Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">,
  point: Point,
) {
  const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
  const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
  return Math.hypot(dx, dy) <= 240;
}

export function prismPalette(provider: ProviderDriverKind) {
  switch (provider) {
    case "antigravity":
      return "#4285f4, #38bdf8, #ffffff, #4285f4";
    case "claudeAgent":
      return "#e87954, #f59e0b, #fde68a, #e87954";
    case "codex":
      return "#cbd5e1, #94a3b8, #ffffff, #cbd5e1";
    default:
      return "#4285f4, #9b72cb, #ea4335, #fbbc04, #4285f4";
  }
}

export interface PrismSelection {
  draftKey: string;
  provider: ProviderDriverKind;
  model: string;
}

export function switchedPrismModel(previous: PrismSelection | null, next: PrismSelection) {
  return (
    previous?.draftKey === next.draftKey &&
    (previous.provider !== next.provider || previous.model !== next.model)
  );
}

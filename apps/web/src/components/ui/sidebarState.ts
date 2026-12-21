export type ResponsiveSidebarState = "expanded" | "collapsed";

export const SIDEBAR_HOVER_OPEN_DELAY_MS = 80;
export const SIDEBAR_HOVER_CLOSE_DELAY_MS = 220;

export function resolveSidebarState(input: {
  isMobile: boolean;
  open: boolean;
  openMobile: boolean;
}): ResponsiveSidebarState {
  return (input.isMobile ? input.openMobile : input.open) ? "expanded" : "collapsed";
}

export function canSidebarHoverReveal(input: {
  collapsible: "offcanvas" | "icon" | "none";
  hoverReveal: boolean;
  isMobile: boolean;
  open: boolean;
  side: "left" | "right";
}): boolean {
  return (
    !input.isMobile &&
    input.hoverReveal &&
    input.collapsible === "offcanvas" &&
    input.side === "left" &&
    !input.open
  );
}

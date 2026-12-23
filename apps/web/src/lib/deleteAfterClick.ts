import type { MouseEvent } from "react";
import { isMacPlatform } from "./utils";

// Selecting a row can immediately move focus to the composer or Ghostty.
// Only the very next key belongs to the click. Never infer a target from the open panel.
export function deleteAfterClick(event: MouseEvent, remove: () => void) {
  if (event.button !== 0 || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey)
    return;
  const element = event.currentTarget;
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const cancel = () => controller.abort();
  view.addEventListener("blur", cancel, { signal: controller.signal });
  doc.addEventListener("pointerdown", cancel, options);
  doc.addEventListener("beforeinput", cancel, options);
  doc.addEventListener("compositionstart", cancel, options);
  view.addEventListener(
    "keydown",
    (key) => {
      cancel();
      if (
        (key.key !== "Delete" &&
          !(key.key === "Backspace" && isMacPlatform(view.navigator.platform))) ||
        key.defaultPrevented ||
        key.isComposing ||
        key.repeat ||
        key.shiftKey ||
        key.metaKey ||
        key.ctrlKey ||
        key.altKey ||
        !element.getClientRects().length ||
        doc.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]') ||
        doc.getSelection()?.isCollapsed === false
      )
        return;
      const focused = doc.activeElement;
      if (
        focused?.closest('input,textarea,select,[contenteditable="true"]') &&
        !focused.matches("textarea.t3-ghostty-input") &&
        !(
          focused.closest('[data-workspace-area="composer"]') &&
          !focused.textContent &&
          focused.matches('[contenteditable="true"]')
        )
      )
        return;
      key.preventDefault();
      key.stopPropagation();
      remove();
    },
    options,
  );
}

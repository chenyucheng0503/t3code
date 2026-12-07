import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  MessageId,
  type AssistantCitation,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MessagesSquareIcon, QuoteIcon, Volume2Icon } from "lucide-react";
import { use, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  captureAssistantTextSelection,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "~/lib/selectionActions";
import { observeResize } from "~/lib/observeResize";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { HiddenThreadContext } from "./backgroundThread";

export function AssistantSelectionToolbar({
  viewport,
  threadRef,
  onCite,
  onCiteToSideChat,
  sideChatDisabledReason,
  readFromHere,
}: {
  onCiteToSideChat?: ((citation: AssistantCitation) => Promise<boolean>) | undefined;
  sideChatDisabledReason?: string | null | undefined;
  viewport: HTMLElement | null;
  threadRef: ScopedThreadRef;
  onCite?: (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean;
  /** Reads a reply aloud from the start of the selection. */
  readFromHere?: {
    readonly canRead: (messageId: MessageId) => boolean;
    readonly read: (messageId: MessageId, node: Node, offset: number) => void;
  };
}) {
  const [selection, setSelection] = useState<{
    citation: AssistantCitation;
    position: SelectionActionPoint;
    sourceAnchor: AssistantCitationSourceAnchor;
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const sidePending = useRef(false);
  const quoteRef = useRef<HTMLButtonElement>(null);
  const sideQuoteRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const hiddenThread = use(HiddenThreadContext);
  const gt = useGT();

  const tooLong =
    !!selection && selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const quote = () => {
    if (!selection || tooLong || !onCite?.(selection.citation, selection.sourceAnchor)) return;
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  const sideQuote = async () => {
    if (!selection || tooLong || !onCiteToSideChat || sideChatDisabledReason || sidePending.current)
      return;
    sidePending.current = true;
    const native = window.getSelection();
    const range = native?.rangeCount ? native.getRangeAt(0) : null;
    const accepted = await onCiteToSideChat(selection.citation).finally(() => {
      sidePending.current = false;
    });
    if (!accepted) return;
    // An async fork may finish after the user has made another selection.
    if (native?.rangeCount && native.getRangeAt(0) === range) {
      native.removeAllRanges();
      dismiss();
    } else {
      setSelection((current) => (current === selection ? null : current));
    }
  };
  const triggerQuoteShortcut = useEffectEvent(quote);
  const triggerSideQuoteShortcut = useEffectEvent(sideQuote);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and clamps its position inside the window before paint
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const clamp = () => {
      const rect = toolbar.getBoundingClientRect();
      toolbar.style.left = `${Math.max(8, Math.min(selection.position.x, window.innerWidth - rect.width - 8))}px`;
      toolbar.style.top = `${Math.max(8, Math.min(selection.position.y, window.innerHeight - rect.height - 8))}px`;
    };
    clamp();
    return observeResize(toolbar, clamp);
  }, [selection]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (pointer: SelectionActionPoint | null) => {
      const nativeSelection = window.getSelection();
      const captured = captureAssistantTextSelection(viewport, nativeSelection);
      const messageId = captured?.source.dataset.assistantCitationSource;
      if (!captured || !messageId) {
        clear();
        return;
      }
      const rect = captured.range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [viewportRect])) {
        clear();
        return;
      }
      // A selection can cross blocks with different clipping ancestors.
      const common = captured.range.commonAncestorContainer;
      const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
      let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
      let visible = false;
      for (; node && !visible; node = walker.nextNode()) {
        if (!captured.range.intersectsNode(node)) continue;
        if (node.parentElement && getComputedStyle(node.parentElement).userSelect === "none")
          continue;
        const fragment = document.createRange();
        fragment.selectNodeContents(node);
        if (node === captured.range.startContainer) {
          fragment.setStart(node, captured.range.startOffset);
        }
        if (node === captured.range.endContainer) {
          fragment.setEnd(node, captured.range.endOffset);
        }
        if (!fragment.toString().trim()) continue;
        const lines = Array.from(fragment.getClientRects());
        if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
        const clips: Pick<DOMRect, "left" | "right" | "top" | "bottom">[] = [viewportRect];
        for (
          let element = node.parentElement;
          element && element !== viewport;
          element = element.parentElement
        ) {
          const style = getComputedStyle(element);
          const clipX = style.overflowX !== "visible";
          const clipY = style.overflowY !== "visible";
          if (!clipX && !clipY) continue;
          const bounds = element.getBoundingClientRect();
          const left = bounds.left + element.clientLeft;
          const top = bounds.top + element.clientTop;
          clips.push({
            left: clipX ? left : -Infinity,
            right: clipX ? left + element.clientWidth : Infinity,
            top: clipY ? top : -Infinity,
            bottom: clipY ? top + element.clientHeight : Infinity,
          });
        }
        visible = lines.some((line) => isSelectionRectVisible(line, clips));
      }
      if (!visible) {
        clear();
        return;
      }
      const rects = captured.range.getClientRects();
      const pointerOnText =
        pointer !== null &&
        Array.from(rects).some(
          (line) =>
            pointer.x >= line.left - 8 &&
            pointer.x <= line.right + 8 &&
            pointer.y >= line.top - 8 &&
            pointer.y <= line.bottom + 8,
        );
      setSelection({
        sourceAnchor: { source: captured.source, range: captured.range, viewport },
        citation: {
          version: 1,
          ...threadRef,
          messageId: MessageId.make(messageId),
          ...captured.selector,
        },
        position: resolveSelectionActionPosition({
          bounds: viewportRect,
          selectionRect: rects.item(rects.length - 1) ?? rect,
          pointer: pointerOnText ? pointer : null,
          viewport: { width: window.innerWidth, height: window.innerHeight },
        }),
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const focusActions = (event: KeyboardEvent) => {
      const toolbar = toolbarRef.current;
      if (event.isComposing || event.defaultPrevented || !toolbar) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
        const key = event.key.toLowerCase();
        if (
          (key === "l" && quoteRef.current && !quoteRef.current.disabled) ||
          (key === "e" && sideQuoteRef.current && !sideQuoteRef.current.disabled)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (key === "l") triggerQuoteShortcut();
          else void triggerSideQuoteShortcut();
          return;
        }
      }
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        toolbar.contains(event.target as Node)
      ) {
        return;
      }
      const action = toolbar.querySelector<HTMLButtonElement>("button:enabled");
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      action.focus({ preventScroll: true });
    };
    // A visible embedded timeline owns shortcuts only while its selection toolbar exists.
    if (!hiddenThread) document.addEventListener("keydown", focusActions, true);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("keydown", focusActions, true);
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [hiddenThread, threadRef, viewport]);

  if (!selection) return null;
  const { messageId } = selection.citation;
  const readable = readFromHere?.canRead(messageId) === true;
  const read = () => {
    const { range } = selection.sourceAnchor;
    readFromHere?.read(messageId, range.startContainer, range.startOffset);
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  if (!onCite && !onCiteToSideChat && !readable) return null;
  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={gt`Selection actions`}
      className="fixed z-50 flex w-max max-w-[calc(100vw-1rem)] gap-1"
      style={{ left: selection.position.x, top: selection.position.y }}
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (!(event.metaKey || event.ctrlKey)) event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {onCite ? (
        <Button
          ref={quoteRef}
          type="button"
          size="xs"
          variant="glass"
          disabled={tooLong}
          aria-label={
            tooLong ? gt`Selection is too long to quote` : gt`Quote selection in composer`
          }
          aria-keyshortcuts="Meta+L Control+L"
          onClick={quote}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5" />
          {tooLong
            ? gt`Shorten selection`
            : gt({ context: "verb, button that quotes the selected text" })`Quote`}
        </Button>
      ) : null}
      {onCiteToSideChat && !tooLong ? (
        <SharedTooltipTrigger
          disabled={!sideChatDisabledReason}
          label={sideChatDisabledReason}
          render={
            <span>
              <Button
                ref={sideQuoteRef}
                type="button"
                size="xs"
                variant="glass"
                disabled={!!sideChatDisabledReason}
                aria-label={gt`Quote selection in side chat`}
                aria-keyshortcuts="Meta+E Control+E"
                aria-description={sideChatDisabledReason ?? undefined}
                onClick={() => void sideQuote()}
              >
                <MessagesSquareIcon aria-hidden="true" className="size-3.5" />
                {gt({
                  context: "verb, button that quotes selected text in a side chat",
                })`Side Quote`}
              </Button>
            </span>
          }
        />
      ) : null}
      {readable ? (
        <Button type="button" size="xs" variant="glass" onClick={read}>
          <Volume2Icon aria-hidden="true" className="size-3.5" />
          {gt`Read from here`}
        </Button>
      ) : null}
    </div>,
    document.body,
  );
}

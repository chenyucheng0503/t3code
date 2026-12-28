import { RegistryContext } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { threadSearchRecency } from "@t3tools/client-runtime/state/thread-search";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { use, useId, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { readUnsentDraftKeys } from "../../composerDraftStore";
import { resolveShortcutCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { readPagePanelRef } from "../../state/pagePanel";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useQuietThreadShell } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import {
  buildThreadRouteParams,
  isThreadRoutePathname,
  resolveThreadRouteRef,
} from "../../threadRoutes";
import { useProjectLookups } from "../CommandPaletteLookups";
import { threadShortcutContext } from "../Sidebar.logic";
import { RecentThreadRowBody, useRecentThreadRowDetails } from "./RecentThreadRowBody";
import {
  COMMAND_ACTIVE_ROW_CLASS,
  COMMAND_ROW_INDICATOR_CLASS,
  CommandFooter,
  CommandListHeading,
  CommandOverlayPopup,
} from "../ui/command";
import { cn } from "~/lib/utils";
import { Kbd, KbdGroup } from "../ui/kbd";
import {
  openSwitcher,
  switcherKeyEvent,
  tapTarget,
  updateSwitcher,
  type SwitcherEvent,
  type SwitcherOpen,
  type SwitcherResult,
} from "./recentThreadSwitcher.logic";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { useUiStateStore } from "../../uiStateStore";
import { recentSideChats } from "./recentSideChats.logic";
import {
  recentThreadStatus,
  recentThreadPriority,
  selectRecentThreads,
} from "./recentThreadVisits.logic";
import {
  readThreadVisits,
  recordThreadVisit,
  setRecentThreadSwitcherOpen,
} from "./recentThreadVisitsStore";

const SHOW_DELAY_MS = 200;

interface SwitcherView {
  readonly open: SwitcherOpen;
  // Read once, when the switcher opens.
  readonly now: string;
}

type Dispatch = (event: SwitcherEvent) => void;

const threadKeyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

// Closed popups can stay mounted, so only open ones count.
const MODAL_SELECTOR =
  '[data-slot="dialog-popup"][data-open],[data-slot="media-dialog-popup"][data-open],[data-slot="alert-dialog-popup"][data-open],[data-slot="sheet-popup"][data-open]';

// Window listeners added after the dispatcher's, such as the chat's while the terminal is
// focused, act on handled keys too.
function takeEvent(event: KeyboardEvent) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function createRecentThreadSwitcher(router: AnyRouter, registry: AtomRegistry.AtomRegistry) {
  let view: SwitcherView | null = null;
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let releaseKeys: (() => void) | null = null;
  let stop: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const listedThreads = () => registry.get(environmentThreadShells.liveNavigationThreadShellsAtom);

  const visibleThreads = () => registry.get(environmentThreadShells.visibleThreadShellsAtom);
  const eligibleSideChats = (
    threads: readonly EnvironmentThreadShell[],
    unsentDraftKeys = readUnsentDraftKeys(),
  ) =>
    recentSideChats(
      threads,
      registry.get(environmentThreadShells.threadShellsAtom),
      registry.get(environmentThreadShells.delegatedUnderParentAtom),
      useUiStateStore.getState().threadLastVisitedAtById,
      unsentDraftKeys,
    );

  const routeThreadRef = () => resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
  const readShortcutContext = () =>
    threadShortcutContext(routeThreadRef() ?? readPagePanelRef(router.state.location.pathname));

  const navigateTo = (threadKey: string) => {
    const ref = parseScopedThreadKey(threadKey);
    if (ref === null) return;
    const threads = visibleThreads();
    const thread = threads.find((candidate) => threadKeyOf(candidate) === threadKey);
    if (!thread) return;
    const eligible = thread.lineage.sideChat
      ? eligibleSideChats(threads).has(thread)
      : listedThreads().some((candidate) => threadKeyOf(candidate) === threadKey);
    if (!eligible) return;
    const route = resolveThreadOpenRoute(ref, thread, false);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(route),
    });
  };

  const apply = (result: SwitcherResult, now = view?.now ?? "") => {
    view = result.state === null ? null : { open: result.state, now };
    setRecentThreadSwitcherOpen(view !== null);
    for (const listener of listeners) listener();
    if (view === null) {
      clearTimeout(showTimer ?? undefined);
      showTimer = null;
      releaseKeys?.();
      releaseKeys = null;
    }
    // A thread archived or deleted while the list was open is not opened.
    if (result.switchTo !== null) navigateTo(result.switchTo);
  };

  const dispatch: Dispatch = (event) => {
    if (view !== null) apply(updateSwitcher(view.open, event));
  };

  const readList = (backwards: boolean, now: string) => {
    const visits = readThreadVisits();
    // latestLocation includes a pending navigation on a rapid second tap.
    const firstRef = visits[0] ? parseScopedThreadKey(visits[0]) : null;
    const current =
      firstRef && isThreadRoutePathname(router.latestLocation.pathname, firstRef)
        ? visits[0]
        : null;
    const localVisits = useUiStateStore.getState().threadLastVisitedAtById;
    const unsentDraftKeys = readUnsentDraftKeys();
    const chats = eligibleSideChats(visibleThreads(), unsentDraftKeys);
    const panels = useRightPanelStore.getState().byThreadKey;
    const activePanel = selectActiveRightPanelSurface(panels, current ? firstRef : null);
    const activeKey =
      firstRef && activePanel?.kind === "thread"
        ? scopedThreadKey(scopeThreadRef(firstRef.environmentId, activePanel.threadId))
        : null;
    const visitOrder = new Map(visits.map((key, index) => [key, index]));
    const threads = [...listedThreads(), ...chats.keys()];
    const keys = selectRecentThreads(threads, (thread) => {
      const key = threadKeyOf(thread);
      const { opens, activityAt } = threadSearchRecency(thread);
      return {
        current: key === current,
        priority: recentThreadPriority(
          recentThreadStatus(thread, localVisits[key], now, unsentDraftKeys.has(key)),
        ),
        recentUse: opens?.openedAt ?? activityAt ?? 0,
        visitIndex: visitOrder.get(key),
      };
    }).map(threadKeyOf);
    return {
      keys,
      options: { backwards, currentIndex: current ? keys.indexOf(current) : -1, activeKey },
    };
  };

  const onKeyDown = (event: KeyboardEvent) => {
    takeEvent(event);
    const command = resolveShortcutCommand(event, registry.get(primaryServerKeybindingsAtom), {
      matchCommand: (candidate) =>
        candidate === "thread.recent.next" || candidate === "thread.recent.previous",
      readContext: () => ({
        ...readShortcutContext(),
        editableFocus: isEditableFocused(event.target),
      }),
    });
    const switcherEvent = switcherKeyEvent(event, command);
    if (switcherEvent !== null) dispatch(switcherEvent);
    return true;
  };

  const open = (event: KeyboardEvent, backwards: boolean) => {
    if (isCommandPaletteOpen() || document.querySelector(MODAL_SELECTOR) !== null) return false;
    takeEvent(event);
    const now = new Date().toISOString();
    const list = readList(backwards, now);
    // Only Ctrl is held for the list; any other binding switches at once.
    if (!event.ctrlKey) {
      const target = tapTarget(list.keys, list.options);
      if (target !== null) navigateTo(target);
      return;
    }
    apply(openSwitcher(list.keys, list.options), now);
    if (view === null) return;
    // Capture scopes run newest first, so this one beats any a component (the composer's stash)
    // registered since mount.
    releaseKeys = registerCommands({}, { capture: true, onKeyDown });
    showTimer = setTimeout(() => dispatch({ type: "show" }), SHOW_DELAY_MS);
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Control") dispatch({ type: "commit" });
  };
  const onBlur = () => dispatch({ type: "cancel" });
  // Once shown, the list's own backdrop takes outside presses.
  const onPointerDown = () => {
    if (view !== null && !view.open.shown) dispatch({ type: "cancel" });
  };
  const recordVisit = (ref: ScopedThreadRef | null) => {
    if (ref !== null) recordThreadVisit(scopedThreadKey(ref));
  };

  const start = () => {
    recordVisit(routeThreadRef());
    const disposers = [
      // onBeforeLoad counts a visit before its route resolves and still fires after redirects like /settings.
      router.subscribe("onBeforeLoad", ({ toLocation }) =>
        recordVisit(resolveThreadRouteRef(router.matchRoutes(toLocation).at(-1)?.params ?? {})),
      ),
      registerCommands(
        {
          "thread.recent.next": (event) => open(event, false),
          "thread.recent.previous": (event) => open(event, true),
        },
        {
          capture: true,
          context: readShortcutContext,
          keybindings: () => registry.get(primaryServerKeybindingsAtom),
        },
      ),
    ];
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      for (const dispose of disposers) dispose();
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pointerdown", onPointerDown, true);
      onBlur();
    };
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (listeners.size === 1) stop = start();
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      stop?.();
      stop = null;
    };
  };

  return { subscribe, getSnapshot: () => view, dispatch };
}

/** Ctrl+Tab's recent threads: a tap flips back, a hold shows the list. */
export function RecentThreadSwitcher() {
  const router = useRouter();
  const registry = use(RegistryContext);
  const [liveRegion, setLiveRegion] = useState<HTMLElement | null>(null);
  const [switcher] = useState(() => createRecentThreadSwitcher(router, registry));
  const view = useSyncExternalStore(switcher.subscribe, switcher.getSnapshot, switcher.getSnapshot);

  return (
    <>
      {/* Focus stays where it was, so the highlighted row is read out here. Mounted while closed:
          screen readers often skip a live region that arrives already holding text. */}
      <div ref={setLiveRegion} aria-live="polite" aria-atomic="true" className="sr-only" />
      {view?.open.shown ? (
        <RecentThreadList view={view} liveRegion={liveRegion} dispatch={switcher.dispatch} />
      ) : null}
    </>
  );
}

const scrollIntoView = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

function RecentThreadList(props: {
  readonly view: SwitcherView;
  readonly liveRegion: HTMLElement | null;
  readonly dispatch: Dispatch;
}) {
  const { open, now } = props.view;
  const headingId = useId();
  const { projectByKey } = useProjectLookups();
  return (
    <div
      className="fixed inset-0 z-[130] [-webkit-app-region:no-drag]"
      onPointerDown={(event) => {
        event.preventDefault();
        props.dispatch({ type: "cancel" });
      }}
    >
      {/* Pressing on the list keeps focus where it was. */}
      <CommandOverlayPopup
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <div className="flex min-h-0 flex-col p-2">
          <CommandListHeading id={headingId}>
            <T>Recent threads</T>
          </CommandListHeading>
          <div
            role="listbox"
            aria-labelledby={headingId}
            className="min-h-0 overflow-y-auto overscroll-contain"
          >
            {open.order.map((key, index) => (
              <RecentThreadRow
                key={key}
                threadKey={key}
                projectByKey={projectByKey}
                now={now}
                current={index === open.currentIndex}
                index={index}
                count={open.order.length}
                selected={index === open.highlight}
                liveRegion={props.liveRegion}
                dispatch={props.dispatch}
              />
            ))}
          </div>
        </div>
        <CommandFooter>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <KbdGroup>
              <Kbd>{isMacPlatform(navigator.platform) ? "⌃" : "Ctrl"}</Kbd>
              <span>
                <T>Release to open</T>
              </span>
            </KbdGroup>
            <KbdGroup>
              <Kbd>Esc</Kbd>
              <span>
                <T>Cancel</T>
              </span>
            </KbdGroup>
          </div>
        </CommandFooter>
      </CommandOverlayPopup>
    </div>
  );
}

function RecentThreadRow(props: {
  readonly threadKey: string;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly now: string;
  readonly current: boolean;
  readonly index: number;
  readonly count: number;
  readonly selected: boolean;
  readonly liveRegion: HTMLElement | null;
  readonly dispatch: Dispatch;
}) {
  const thread = useQuietThreadShell(parseScopedThreadKey(props.threadKey));
  const parent = useQuietThreadShell(
    thread?.lineage.sideChat && thread.lineage.parentThreadId
      ? scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId)
      : null,
  );
  if (!thread || thread.archivedAt !== null) return null;
  return (
    <RecentThreadRowContent
      {...props}
      thread={thread}
      project={props.projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null}
      parentThreadTitle={parent?.title ?? null}
    />
  );
}

function RecentThreadRowContent(props: {
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly parentThreadTitle: string | null;
  readonly now: string;
  readonly current: boolean;
  readonly index: number;
  readonly count: number;
  readonly selected: boolean;
  readonly liveRegion: HTMLElement | null;
  readonly dispatch: Dispatch;
}) {
  const { thread, project, index, selected, dispatch } = props;
  const gt = useGT();
  const details = useRecentThreadRowDetails(thread, props.now);
  const spoken = [
    thread.title,
    thread.lineage.sideChat ? gt`Side chat` : null,
    props.parentThreadTitle,
    project?.title,
    details.environmentLabel,
    details.hasUnsentDraft ? gt`Unsent draft` : null,
    details.snoozeLabel,
    details.topStatus?.label,
    props.current ? gt({ context: "the thread you are on now" })`current` : null,
    gt`${{ position: index + 1 }} of ${{ count: props.count }}`,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      ref={selected ? scrollIntoView : undefined}
      role="option"
      aria-selected={selected}
      aria-label={spoken}
      className={cn(
        "flex cursor-default select-none items-center",
        COMMAND_ROW_INDICATOR_CLASS,
        selected && COMMAND_ACTIVE_ROW_CLASS,
      )}
      onClick={() => dispatch({ type: "choose", index })}
      // On macOS a primary click with Ctrl held, as the list is, is a context menu.
      onContextMenu={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        dispatch({ type: "choose", index });
      }}
    >
      <RecentThreadRowBody
        thread={thread}
        title={thread.title}
        project={project}
        parentThreadTitle={props.parentThreadTitle}
        active={selected}
        current={props.current}
        details={details}
        ariaHidden
      />
      {selected && props.liveRegion ? createPortal(spoken, props.liveRegion) : null}
    </div>
  );
}

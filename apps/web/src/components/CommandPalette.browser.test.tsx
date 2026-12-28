import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { useThreadSearch } from "../state/queries";
import { makeThreadFixture } from "../test-fixtures";
import type { Project, Thread } from "../types";
import { CommandPalette } from "./CommandPaletteHost";
import { filterCommandPaletteGroups } from "./CommandPalette.logic";
import { useUiStateStore } from "../uiStateStore";

const entities = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
  activeThread: undefined as Thread | undefined,
  delegatedUnderParent: new Set<string>() as ReadonlySet<string>,
  environmentIdentities: [] as ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>,
  handleNewThread: vi.fn(async () => undefined),
  preloadThreadPullRequestsPanel: vi.fn(),
}));
vi.mock("./CommandPalette.logic", { spy: true });
vi.mock("./chat/rightPanelSurfacePreload", async (original) => ({
  ...(await original<typeof import("./chat/rightPanelSurfacePreload")>()),
  preloadThreadPullRequestsPanel: entities.preloadThreadPullRequestsPanel,
}));
vi.mock("../state/server", async (original) => {
  const actual = await original<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const { THREAD_JUMP_KEYBINDING_COMMANDS } = await import("@t3tools/contracts/keybindings");
  // The default jump bindings are desktop-only; these hold in the browser too.
  const jumpBindings = compileResolvedKeybindingsConfig(
    THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
      key: `mod+${index + 1}`,
      command,
    })),
  );
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(jumpBindings) };
});
vi.mock("../hooks/useHandleNewThread", async (original) => {
  const actual = await original<typeof import("../hooks/useHandleNewThread")>();
  return {
    ...actual,
    useHandleNewThread: () => ({
      ...actual.useHandleNewThread(),
      activeThread: entities.activeThread,
      handleNewThread: entities.handleNewThread,
    }),
  };
});
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => entities.projects,
  useDelegatedUnderParent: () => entities.delegatedUnderParent,
  readThreadShells: () => entities.threads,
  usePaletteThreadShells: () => entities.threads,
  readVisibleThreadShells: () => entities.threads,
  useServerConfigs: () =>
    new Map([[EnvironmentId.make("local"), { environment: { capabilities: {} } }]]),
}));

vi.mock("../state/environments", async (original) => {
  const actual = await original<typeof import("../state/environments")>();
  return {
    ...actual,
    useEnvironmentIdentities: () =>
      entities.environmentIdentities.length > 0
        ? entities.environmentIdentities
        : actual.useEnvironmentIdentities(),
  };
});

vi.mock(import("../state/queries"), async (original) => {
  const queries = await original();
  return { ...queries, useThreadSearch: vi.fn(queries.useThreadSearch) };
});

function setup(state: Partial<typeof entities> = {}) {
  // Earlier browser test files share this origin's localStorage; a remembered project
  // that is not listed here hides the default "New thread in <project>" row.
  removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  entities.projects = state.projects ?? [];
  entities.threads = state.threads ?? [];
  entities.activeThread = state.activeThread;
  entities.delegatedUnderParent = state.delegatedUnderParent ?? new Set();
  entities.environmentIdentities = state.environmentIdentities ?? [];
  entities.handleNewThread.mockClear();
  vi.mocked(useThreadSearch).mockReset();
  entities.preloadThreadPullRequestsPanel.mockClear();
}

function setupThreadWithLinkedPullRequest() {
  const thread = makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/app",
        number: 1,
        url: "https://github.com/acme/app/pull/1",
        source: "manual",
        linkedAt: "2026-03-01T00:00:00.000Z",
        snapshot: null,
        stack: null,
      },
    ],
  });
  setup({ threads: [thread], activeThread: thread });
}

function makeProject(title: string): Project {
  return {
    id: ProjectId.make(title),
    environmentId: EnvironmentId.make("local"),
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    scripts: [],
  };
}

/** Newest first, so `alpha N` is the Nth search result. */
function makeSearchableThreads(count: number) {
  return Array.from({ length: count }, (_, index) =>
    makeThreadFixture({
      id: ThreadId.make(`alpha-${index}`),
      environmentId: EnvironmentId.make("local"),
      title: `alpha ${index}`,
      updatedAt: new Date(Date.UTC(2026, 2, 1, 0, count - index)).toISOString(),
    }),
  );
}

describe("CommandPalette open intents", () => {
  it("renders empty-query recent threads with Ctrl+Tab statuses, subtitle, and active icon colors", async () => {
    const project = makeProject("Palette project");
    const workingThread = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("recent-working"),
      title: "Deploy pipeline",
      updatedAt: "2026-03-03T12:00:00.000Z",
      latestUserMessageAt: "2026-03-03T12:00:00.000Z",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-working"),
        activityStartedAt: "2026-03-03T11:59:00.000Z",
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        updatedAt: "2026-03-03T12:00:00.000Z",
        lastError: null,
      },
    });
    const doneThread = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("recent-done"),
      title: "Completed task",
      updatedAt: "2026-03-03T11:00:00.000Z",
      latestUserMessageAt: "2026-03-03T11:00:00.000Z",
      lastVisitedAt: "2026-03-03T10:00:00.000Z",
      runtime: null,
      latestRun: {
        runId: RunId.make("run-done"),
        status: "completed",
        assistantMessageId: null,
        requestedAt: "2026-03-03T10:55:00.000Z",
        startedAt: "2026-03-03T10:55:00.000Z",
        completedAt: "2026-03-03T11:00:00.000Z",
      },
    });
    const rtlThread = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("recent-rtl"),
      title: "مرحبا",
      updatedAt: "2026-03-03T10:00:00.000Z",
      latestUserMessageAt: "2026-03-03T10:00:00.000Z",
      runtime: null,
    });
    const parent = makeThreadFixture({
      id: ThreadId.make("parent-palette"),
      environmentId: project.environmentId,
      title: "Release plan",
    });
    const lineage = {
      parentThreadId: parent.id,
      rootThreadId: parent.id,
      relationshipToParent: "fork" as const,
      sideChat: true,
    };
    const neverVisited = {
      ...doneThread,
      lineage,
      id: ThreadId.make("never-visited"),
      title: "Verify build",
      lastVisitedAt: null,
    };
    const read = {
      ...neverVisited,
      id: ThreadId.make("read"),
      title: "Check format",
      lastVisitedAt: doneThread.updatedAt,
    };
    const empty = makeThreadFixture({
      lineage,
      environmentId: project.environmentId,
      title: "Unused chat",
    });
    const agent = {
      ...doneThread,
      id: ThreadId.make("agent"),
      title: "Background agent",
      lineage: { ...lineage, relationshipToParent: "subagent" as const, sideChat: false },
    };
    setup({
      projects: [project],
      activeThread: parent,
      threads: [
        parent,
        { ...workingThread, lineage },
        { ...doneThread, lineage },
        rtlThread,
        neverVisited,
        read,
        empty,
        agent,
      ],
      environmentIdentities: [{ environmentId: project.environmentId, label: "Local" }],
    });
    await using screen = await render(
      <>
        <CommandPalette>{null}</CommandPalette>
        <span data-testid="probe-primary" className="text-primary" />
        <span data-testid="probe-muted" className="text-muted-foreground" />
        <span data-testid="probe-icon-muted" className="text-icon-muted" />
      </>,
      { router: "/local/parent-palette" },
    );

    openCommandPalette({});
    const workingRow = page.getByRole("option", { name: /Deploy pipeline/ });
    const doneRow = page.getByRole("option", { name: /Completed task/ });
    const rtlRow = page.getByRole("option", { name: /مرحبا/ });
    await expect.element(doneRow).toHaveAttribute("data-active", "true");
    await expect.element(workingRow.getByText(/^Working/)).toBeVisible();
    await expect.element(workingRow.getByText("Palette project", { exact: true })).toBeVisible();
    await expect.element(workingRow.getByText("Local", { exact: true })).toBeVisible();
    await expect.element(doneRow.getByText("Done", { exact: true })).toBeVisible();
    await expect.element(rtlRow.getByRole("time")).toBeVisible();
    await expect.element(workingRow.getByText("btw", { exact: true })).toBeVisible();
    await expect.element(workingRow.getByText(parent.title, { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /Verify build/ }).getByText("Done"))
      .toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /Check format/ }).getByRole("time"))
      .toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /Unused chat|Background agent/ }))
      .not.toBeInTheDocument();

    const primaryColor = getComputedStyle(page.getByTestId("probe-primary").element()).color;
    const mutedColor = getComputedStyle(page.getByTestId("probe-muted").element()).color;
    const iconMutedColor = getComputedStyle(page.getByTestId("probe-icon-muted").element()).color;

    const statusMeta = doneRow.element().querySelector('[data-slot="recent-thread-meta"]');
    const statusLabel = statusMeta?.querySelector("span");
    const statusSvg = statusMeta?.querySelector("svg");
    const machineSvg = doneRow.element().querySelector("svg.text-icon-muted");
    expect(statusLabel).not.toBeNull();
    expect(statusSvg).not.toBeNull();
    expect(machineSvg).not.toBeNull();
    expect(getComputedStyle(statusSvg!).color).toBe(getComputedStyle(statusLabel!).color);
    expect(getComputedStyle(statusSvg!).color).not.toBe(mutedColor);
    expect(getComputedStyle(machineSvg!).color).toBe(iconMutedColor);
    expect(getComputedStyle(machineSvg!).color).not.toBe(primaryColor);

    const rtlRowRect = rtlRow.element().getBoundingClientRect();
    const rtlTitleRect = rtlRow
      .getByText("مرحبا", { exact: true })
      .element()
      .getBoundingClientRect();
    expect(rtlTitleRect.left - rtlRowRect.left).toBeLessThan(80);
    await workingRow.click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe("/local/parent-palette"),
    );
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, {
        environmentId: parent.environmentId,
        threadId: parent.id,
      }),
    ).toMatchObject({ kind: "thread", threadId: workingThread.id });
  });

  it("shows unsent draft icons and ranks drafts after snoozed and before ordinary threads", async () => {
    const project = makeProject("Palette project");
    const active = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("active-draft-order"),
      title: "Current thread",
      updatedAt: "2026-03-06T00:00:00.000Z",
    });
    const workingWithDraft = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("working-with-draft"),
      title: "Running with draft",
      updatedAt: "2026-03-01T00:00:00.000Z",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-draft"),
        activityStartedAt: "2026-03-01T00:00:00.000Z",
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        updatedAt: "2026-03-01T00:00:00.000Z",
        lastError: null,
      },
    });
    const snoozed = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("snoozed-draft-order"),
      title: "Snoozed thread",
      updatedAt: "2026-03-01T00:00:00.000Z",
      snoozedUntil: "2999-01-01T00:00:00.000Z",
    });
    const drafted = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("drafted-order"),
      title: "Drafted thread",
      updatedAt: "2026-03-02T00:00:00.000Z",
    });
    const ordinary = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("ordinary-order"),
      title: "Ordinary newer thread",
      updatedAt: "2026-03-05T00:00:00.000Z",
    });
    const previousDrafts = useComposerDraftStore.getState();
    using _restoreDrafts = {
      [Symbol.dispose]: () => useComposerDraftStore.setState(previousDrafts, true),
    };
    useComposerDraftStore
      .getState()
      .setPrompt(scopeThreadRef(drafted.environmentId, drafted.id), "WIP follow-up");
    useComposerDraftStore
      .getState()
      .setPrompt(
        scopeThreadRef(workingWithDraft.environmentId, workingWithDraft.id),
        "Queued follow-up",
      );
    setup({
      projects: [project],
      activeThread: active,
      threads: [active, ordinary, drafted, snoozed, workingWithDraft],
    });
    await using _screen = await render(
      <>
        <CommandPalette>{null}</CommandPalette>
        <span data-testid="probe-warning" className="text-warning-foreground" />
      </>,
      { router: "/local/active-draft-order" },
    );

    openCommandPalette({});
    const options = page.getByRole("option");
    const workingRow = page.getByRole("option", { name: /Running with draft/ });
    const snoozedRow = page.getByRole("option", { name: /Snoozed thread/ });
    const draftedRow = page.getByRole("option", { name: /Drafted thread/ });
    const ordinaryRow = page.getByRole("option", { name: /Ordinary newer thread/ });
    await expect.element(options.nth(0)).toHaveAccessibleName(/Running with draft/);
    await expect.element(options.nth(1)).toHaveAccessibleName(/Snoozed thread/);
    await expect.element(options.nth(2)).toHaveAccessibleName(/Drafted thread/);
    await expect.element(options.nth(3)).toHaveAccessibleName(/Ordinary newer thread/);
    await expect.element(workingRow.getByRole("img", { name: "Unsent draft" })).toBeVisible();
    await expect.element(workingRow.getByText(/^Working/)).toBeVisible();
    await expect.element(draftedRow.getByRole("img", { name: "Unsent draft" })).toBeVisible();
    await expect.element(snoozedRow.getByText("Snoozed", { exact: true })).toBeVisible();
    expect(ordinaryRow.element().querySelector('[data-slot="recent-thread-draft"]')).toBeNull();

    const warningColor = getComputedStyle(page.getByTestId("probe-warning").element()).color;
    const draftSvg = draftedRow.element().querySelector('[data-slot="recent-thread-draft"] svg');
    expect(draftSvg).not.toBeNull();
    expect(getComputedStyle(draftSvg!).color).toBe(warningColor);
  });

  it("keeps the search hint while a local visit clears the current thread's Woke status", async () => {
    const project = makeProject("Palette project");
    const thread = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      id: ThreadId.make("woke-search-result"),
      title: "Follow up",
      branch: "review-layout",
      snoozedUntil: "2026-01-02T00:00:00.000Z",
    });
    const snoozed = {
      ...thread,
      id: ThreadId.make("snoozed-search-result"),
      title: "Later",
      snoozedUntil: "2999-01-01T00:00:00.000Z",
    };
    setup({ projects: [project], threads: [thread, snoozed], activeThread: thread });
    const visits = useUiStateStore.getState().threadLastVisitedAtById;
    using _restore = {
      [Symbol.dispose]: () => useUiStateStore.setState({ threadLastVisitedAtById: visits }),
    };
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "review-layout" });
    await expect
      .element(page.getByRole("option", { name: /Later/ }).getByText("Snoozed"))
      .toBeVisible();
    const row = page.getByRole("option", { name: /Follow up/ });
    await expect.element(row.getByText("Woke", { exact: true })).toBeVisible();
    await expect.element(row.getByText("Branch:", { exact: true })).toBeVisible();

    const titleRect = row.getByText("Follow up", { exact: true }).element().getBoundingClientRect();
    const contextRect = row
      .getByText("Palette project", { exact: true })
      .element()
      .getBoundingClientRect();
    const metaRect = row
      .element()
      .querySelector('[data-slot="recent-thread-meta"]')!
      .getBoundingClientRect();
    expect(contextRect.left).toBeGreaterThanOrEqual(titleRect.right);
    expect(metaRect.left - contextRect.right).toBeGreaterThan(20);

    await act(() =>
      useUiStateStore
        .getState()
        .markThreadVisited(
          scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
          "2026-01-03T00:00:00.000Z",
        ),
    );
    await expect.element(row.getByText("Current", { exact: true })).toBeVisible();
    await expect.element(row.getByText("Woke", { exact: true })).not.toBeInTheDocument();
    await expect.element(row.getByText("review-layout", { exact: true })).toBeVisible();
  });

  it("shows the matched message time and excerpt alongside a thread needing approval", async () => {
    const thread = makeThreadFixture({ title: "Release notes", hasPendingApprovals: true });
    const query = "migration";
    const messageCreatedAt = "2025-03-14T08:00:00.000Z";
    setup({ threads: [thread] });
    vi.mocked(useThreadSearch).mockReturnValue({
      matches: [
        {
          environmentId: thread.environmentId,
          projectId: thread.projectId,
          threadId: thread.id,
          source: "assistant",
          snippet: "Check the migration",
          messageCreatedAt,
        },
      ],
      query,
      failed: false,
      isPending: false,
      isSettled: true,
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query });
    const row = page.getByRole("option", { name: /Release notes/ });
    await expect.element(row.getByText("Approval", { exact: true })).toBeVisible();
    await expect.element(row.getByText("migration", { exact: true })).toBeVisible();
    await expect.element(row.getByRole("time")).toHaveAttribute("datetime", messageCreatedAt);
  });

  it("drags a searched thread into the current composer without navigating", async () => {
    const environmentId = EnvironmentId.make("remote");
    const threadId = ThreadId.make("dragged-thread");
    setup({
      threads: [makeThreadFixture({ environmentId, id: threadId, title: "Drag this thread" })],
    });
    const onDrop = vi.fn();
    await using screen = await render(
      <CommandPalette>
        <div
          data-thread-context-drop="true"
          ref={(node) => {
            node?.addEventListener("t3-thread-context-drop", onDrop);
          }}
          style={{ position: "fixed", bottom: 0, width: 300, height: 100 }}
        >
          Composer
        </div>
      </CommandPalette>,
    );
    const pathname = screen.router?.state.location.pathname;
    openCommandPalette({ query: "Drag this thread" });
    const row = page.getByRole("option", { name: /Drag this thread/ });
    await expect.element(row).toBeVisible();
    const bounds = row.element().getBoundingClientRect();
    const pointer = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      });
    await act(() => {
      row.element().dispatchEvent(pointer("pointerdown", bounds.x + 20, bounds.y + 10));
      document.dispatchEvent(pointer("pointermove", bounds.x + 30, bounds.y + 20));
    });
    expect(useCommandPaletteStore.getState().open).toBe(false);
    await act(() => {
      document.dispatchEvent(pointer("pointermove", 50, window.innerHeight - 30));
      document.dispatchEvent(pointer("pointerup", 50, window.innerHeight - 30));
    });
    expect(onDrop).toHaveBeenCalledOnce();
    expect((onDrop.mock.calls[0]![0] as CustomEvent).detail).toEqual([
      { environmentId, threadId, title: "Drag this thread" },
    ]);
    expect(screen.router?.state.location.pathname).toBe(pathname);
  });

  it("opens New thread in... with focus in the search input, not the Back button", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });

    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
  });

  it("highlights the first project when New thread in... opens from the root list", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = (id: string, title: string): Project => ({
      id: ProjectId.make(id),
      environmentId,
      title,
      workspaceRoot: `/work/${id}`,
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      scripts: [],
    });
    setup({
      projects: [project("acme", "Acme"), project("beta", "Beta"), project("gamma", "Gamma")],
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await expect
      .element(page.getByPlaceholder("Search commands, projects, and threads..."))
      .toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
    await expect.element(page.getByRole("option").first()).toHaveAttribute("data-highlighted");
    await expect.element(page.getByRole("option").nth(1)).not.toHaveAttribute("data-highlighted");
  });

  it("opens a search intent with its query in the focused input", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "acme" });

    const input = page.getByPlaceholder("Search commands, projects, and threads...");
    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("acme");
  });

  it("opens a searched project's latest listed thread, not a newer subagent, delegated task, or parked thread", async () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("acme");
    const parentId = ThreadId.make("parent");
    const delegatedId = ThreadId.make("delegated");
    setup({
      projects: [
        {
          id: projectId,
          environmentId,
          title: "Acme",
          workspaceRoot: "/work/acme",
          repositoryIdentity: null,
          defaultModelSelection: null,
          createdAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
          scripts: [],
        },
      ],
      threads: [
        makeThreadFixture({
          id: parentId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-02T00:00:00.000Z",
        }),
        makeThreadFixture({
          id: ThreadId.make("subagent"),
          environmentId,
          projectId,
          updatedAt: "2026-03-03T00:00:00.000Z",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
        makeThreadFixture({
          id: delegatedId,
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-04T00:00:00.000Z",
          delegatedFrom: {
            environmentId,
            threadId: parentId,
            title: "Parent",
          },
        }),
        makeThreadFixture({
          id: ThreadId.make("settled"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-05T00:00:00.000Z",
          settledOverride: "settled",
        }),
        makeThreadFixture({
          id: ThreadId.make("snoozed"),
          environmentId,
          projectId,
          latestUserMessageAt: "2026-03-06T00:00:00.000Z",
          snoozedUntil: "2999-01-01T00:00:00.000Z",
        }),
      ],
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Acme" });
    await page.getByRole("option", { name: /Acme/ }).first().click();

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/parent"));
  });

  it("numbers filtered New thread in... rows from 1 and jumps to them", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });
    await userEvent.fill(page.getByPlaceholder("Search..."), "li");
    await expect.element(page.getByRole("option", { name: /server/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: /lima/ })).toMatchTextContent("Ctrl1");
    await userEvent.keyboard("{Control>}1{/Control}");

    await vi.waitFor(() =>
      expect(entities.handleNewThread).toHaveBeenCalledWith({
        environmentId: EnvironmentId.make("local"),
        projectId: ProjectId.make("lima"),
      }),
    );
  });

  it("lets Shift+Home and Shift+End select text in the search input", async () => {
    setup({ projects: [makeProject("server"), makeProject("lima")] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "lima" });
    const input = page.getByRole("combobox");
    await expect.element(input).toHaveValue("lima");
    await expect.element(page.getByRole("option", { name: /lima/ }).first()).toBeVisible();
    const element = input.element() as HTMLInputElement;
    element.setSelectionRange(4, 4);

    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    expect([element.selectionStart, element.selectionEnd]).toEqual([0, 4]);

    element.setSelectionRange(0, 0);
    await userEvent.keyboard("{Shift>}{End}{/Shift}");
    expect([element.selectionStart, element.selectionEnd]).toEqual([0, 4]);
  });

  it("shows the environment label on scratch threads without a project", async () => {
    const environmentId = EnvironmentId.make("remote");
    setup({
      projects: [],
      threads: [
        makeThreadFixture({
          id: ThreadId.make("scratch-thread"),
          environmentId,
          projectId: ProjectId.make("missing-scratch-project"),
          title: "Scratchpad investigation",
          branch: null,
        }),
      ],
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "Scratchpad" });

    const option = page.getByRole("option", { name: /Scratchpad investigation/ });
    await expect.element(option).toBeVisible();
    await expect.element(option.getByText("Remote")).toBeVisible();
  });

  it("preloads the linked items panel when hover after typing highlights its row", async () => {
    setupThreadWithLinkedPullRequest();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox"), "linked");
    const option = page.getByRole("option", { name: /Show linked items/ });
    await option.hover();

    await expect.element(option).toHaveAttribute("data-highlighted");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });

  it("highlights the first row after typing, and one ArrowDown reaches and preloads the second", async () => {
    setupThreadWithLinkedPullRequest();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await userEvent.fill(page.getByRole("combobox"), "stack");
    const rows = page.getByRole("option");
    await expect.element(rows.nth(1)).toMatchTextContent("Show linked items");
    await expect.element(rows.first()).toHaveAttribute("data-active");
    expect(entities.preloadThreadPullRequestsPanel).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}");

    await expect.element(rows.nth(1)).toHaveAttribute("data-active");
    await expect.element(rows.first()).not.toHaveAttribute("data-active");
    expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
  });

  it("moves the highlight without filtering again, and Enter opens the row it reached", async () => {
    setup({ threads: makeSearchableThreads(20) });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    // Typing would leave a debounced message search to land among the moves.
    openCommandPalette({ query: "alpha" });
    const rows = page.getByRole("option", { name: /alpha/ });
    // The first move also records that the user reached the results.
    await rows.nth(1).hover();
    await expect.element(rows.nth(1)).toHaveAttribute("data-active");

    const filterPasses = vi.mocked(filterCommandPaletteGroups);
    filterPasses.mockClear();
    await rows.nth(2).hover();
    await expect.element(rows.nth(2)).toHaveAttribute("data-active");
    await userEvent.keyboard("{ArrowDown>15/}");

    const active = page.getByRole("option", { name: /alpha 17/ });
    await expect.element(active).toHaveAttribute("data-active");
    await expect.element(active).toBeInViewport();
    expect(document.querySelectorAll('[role="option"][data-active]')).toHaveLength(1);
    expect(filterPasses.mock.calls.length, "redundant palette filter passes").toBe(0);

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/alpha-17"));
  });
});

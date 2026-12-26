import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { page } from "vite-plus/test/browser";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../test/render";

const state = vi.hoisted(() => ({
  preview: vi.fn(),
  openLink: vi.fn(),
  projects: undefined as ReadonlyArray<unknown> | undefined,
  threadShells: undefined as
    | Readonly<Record<string, { projectId: string; worktreePath: string | null }>>
    | undefined,
}));
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.preview }));
vi.mock("../browser/useOpenLink", () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  readProjects: () => state.projects ?? [project],
  useProjects: () => [project],
  readProject: () => state.projects?.[0] ?? project,
  readThreadShell: (ref: ScopedThreadRef) =>
    state.threadShells?.[scopedThreadKey(ref)] ?? { projectId: "project", worktreePath: null },
}));
vi.mock("../state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original<typeof import("../state/server")>()),
    environmentServerConfigsAtom: Atom.make(
      new Map([["local", { environment: { capabilities: {} } }]]),
    ),
  };
});

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { resolveLinkTarget } from "../browser/browserLinkTarget";
import ChatMarkdown from "../components/ChatMarkdown";
import { ToastProvider } from "../components/ui/toast";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { useRightPanelStore } from "../rightPanelStore";
import { useDiffPanelStore } from "../diffPanelStore";
import { useOpenChangeRequestLink, useOpenPrLink } from "./openPullRequestLink";

const environmentId = EnvironmentId.make("local");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));
const project = {
  id: "project",
  environmentId,
  workspaceRoot: "/repo",
  repositoryIdentity: {
    provider: "github",
    canonicalKey: "github.com/effect-ts/effect",
    displayName: "Effect-TS/effect",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/Effect-TS/effect.git",
    },
  },
};
const commitUrl = `https://github.com/Effect-TS/effect/commit/${"a".repeat(40)}?plain=1#diff-original`;
const pullRequestCommitUrl = `https://github.com/Effect-TS/effect/pull/1/commits/${"a".repeat(40)}`;
const pullRequestUrl = "https://github.com/Effect-TS/effect/pull/86";

function CommitLink({
  url = commitUrl,
  targetRef = threadRef,
}: {
  url?: string;
  targetRef?: ScopedThreadRef;
}) {
  const open = useOpenChangeRequestLink(targetRef);
  return (
    <a href={url} onClick={(event) => open(event, url)}>
      Commit
    </a>
  );
}

function ThreadPullRequestLink() {
  const open = useOpenChangeRequestLink(threadRef);
  return (
    <a href={pullRequestUrl} onClick={(event) => open(event, pullRequestUrl)}>
      Pull request
    </a>
  );
}

function setup() {
  state.projects = undefined;
  state.threadShells = undefined;
  state.preview.mockReset().mockResolvedValue(AsyncResult.success({ sources: [] }));
  state.openLink.mockReset().mockResolvedValue(undefined);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    pullRequestLinksOpenInApp: true,
    browserLinkTarget: "system",
  });
  useDiffPanelStore.setState({
    byThreadKey: {},
    branchBaseRefByThreadKey: {},
  });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
}

it.each([
  "https://code.byted.org/team/web/merge_requests/42",
  "https://code.byted.org/team/web/compare?from=main&to=dev",
  `https://code.byted.org/team/web/commit/${"a".repeat(40)}`,
])("keeps %s out of the embedded browser even with preview access", (url) => {
  expect(
    resolveLinkTarget({
      url,
      preference: "app",
      canOpenInApp: true,
      event: { metaKey: false, ctrlKey: false },
    }),
  ).toBe("system");
});

it.each([
  ["metaKey", pullRequestUrl],
  ["shiftKey", "https://code.byted.org/ad/nora/compare/main...feature"],
  ["shiftKey", commitUrl],
  ["altKey", commitUrl],
  ["shiftKey", pullRequestCommitUrl],
  ["shiftKey", `${pullRequestCommitUrl}#diff-abcR5`],
  ["altKey", `${pullRequestCommitUrl}#diff-abcR5`],
  ["shiftKey", pullRequestUrl],
  ["altKey", pullRequestUrl],
] as const)("keeps %s clicks on %s native", async (modifier, url) => {
  setup();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CommitLink url={url} />
    </AppAtomRegistryProvider>,
  );
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, [modifier]: true });
  const defaults: boolean[] = [];
  screen.container.addEventListener(
    "click",
    (nativeEvent) => {
      defaults.push(nativeEvent.defaultPrevented);
      nativeEvent.preventDefault();
    },
    { once: true },
  );
  await act(() => screen.getByRole("link", { name: "Commit" }).element().dispatchEvent(event));
  expect(defaults).toEqual([false]);
  expect(state.preview).not.toHaveBeenCalled();
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
});

it.each(["system", "app"] as const)(
  "offers the original unavailable commit URL when web popups are blocked (%s)",
  async (browserLinkTarget) => {
    setup();
    // Without preview access, the "app" preference opens a popup too.
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      pullRequestLinksOpenInApp: true,
      browserLinkTarget,
    });
    using _desktop = stubGlobal("desktopBridge", undefined);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ToastProvider>
          <CommitLink />
        </ToastProvider>
      </AppAtomRegistryProvider>,
    );
    using open = vi.spyOn(window, "open").mockReturnValue(null);
    await screen.getByRole("link", { name: "Commit" }).click();
    await expect
      .element(page.getByRole("button", { name: "Open link", exact: true }))
      .toBeVisible();
    expect(open).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Open link", exact: true }).click();
    expect(open).toHaveBeenCalledExactlyOnceWith(commitUrl, "_blank", "noopener,noreferrer");
    expect(state.openLink).not.toHaveBeenCalled();
  },
);

it.each(["app", "system"] as const)(
  "opens bare and Markdown Codebase comparisons externally and maximizes on Cmd-click (%s)",
  async (browserLinkTarget) => {
    setup();
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      pullRequestLinksOpenInApp: true,
      browserLinkTarget,
    });
    const url = "https://code.byted.org/ad/nora/compare/main...feature";
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ChatMarkdown
          cwd="/repo"
          threadRef={threadRef}
          text={url + "\n\n[Compare branches](" + url + ")"}
        />
      </AppAtomRegistryProvider>,
    );
    const anchors = screen.getByRole("link").elements();
    expect(anchors.map((anchor) => anchor.getAttribute("href"))).toEqual([url, url]);
    for (const anchor of anchors) {
      const defaults: boolean[] = [];
      screen.container.addEventListener(
        "click",
        (event) => {
          defaults.push(event.defaultPrevented);
          event.preventDefault();
        },
        { once: true },
      );
      await act(() =>
        anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
      );
      expect(defaults).toEqual([false]);
      expect(useRightPanelStore.getState().byThreadKey).toEqual({});
      const click = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
      await act(() => anchor.dispatchEvent(click));
      expect(click.defaultPrevented).toBe(true);
      expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]).toMatchObject({
        maximized: true,
        isOpen: true,
        surfaces: [
          {
            kind: "compare",
            repository: "ad/nora",
            projectId: "project",
            baseRef: "main",
            headRef: "feature",
            url,
          },
        ],
      });
      useRightPanelStore.setState({ byThreadKey: {} });
    }
  },
);

it("opens Codebase MR links in the browser and reserves Cmd-click for the thread panel", async () => {
  setup();
  state.projects = [{ ...project, repositoryIdentity: null }];
  const url = "https://code.byted.org/team/web/merge_requests/42/files?view=all#diff";
  function PrButton() {
    const open = useOpenPrLink(threadRef);
    return <button onClick={(event) => open(event, url)}>MR</button>;
  }
  await using screen = await render(
    <AppAtomRegistryProvider>
      <ChatMarkdown cwd="/repo" threadRef={threadRef} text={`[Review](${url})`} />
      <PrButton />
    </AppAtomRegistryProvider>,
  );
  const link = screen.getByRole("link", { name: "Review" }).element();
  const button = screen.getByRole("button", { name: "MR" }).element();
  const defaults: boolean[] = [];
  screen.container.addEventListener(
    "click",
    (event) => {
      defaults.push(event.defaultPrevented);
      event.preventDefault();
    },
    { once: true },
  );
  await act(() => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  expect(defaults).toEqual([false]);
  expect(link.getAttribute("target")).toBe("_blank");
  await act(() =>
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
  );
  expect(state.openLink).toHaveBeenCalledExactlyOnceWith(url, expect.anything());
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  for (const element of [link, button]) {
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    await act(() => element.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]).toMatchObject({
      isOpen: true,
      surfaces: [{ kind: "pull-request", repository: "team/web", number: 42, url }],
    });
    useRightPanelStore.setState({ byThreadKey: {} });
  }
  expect(state.openLink).toHaveBeenCalledOnce();
});

it("opens Codebase commits externally and selects the local diff only on Cmd-click", async () => {
  setup();
  state.projects = [
    {
      ...project,
      repositoryIdentity: {
        provider: "codebase",
        canonicalKey: "code.byted.org/team/web",
        displayName: "team/web",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://code.byted.org/team/web.git",
        },
      },
    },
  ];
  const sha = "a".repeat(40);
  const url = `https://code.byted.org/team/web/commit/${sha}?view=all#diff`;
  state.preview.mockResolvedValue(
    AsyncResult.success({ sources: [{ kind: "commit", headRef: sha }] }),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <ChatMarkdown cwd="/repo" threadRef={threadRef} text={url} />
    </AppAtomRegistryProvider>,
  );
  const link = screen.getByRole("link").element();
  const defaults: boolean[] = [];
  screen.container.addEventListener("click", (event) => {
    defaults.push(event.defaultPrevented);
    event.preventDefault();
  });
  await act(() => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  expect(defaults).toEqual([false]);
  expect(state.preview).not.toHaveBeenCalled();
  await act(() =>
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true })),
  );
  expect(defaults).toEqual([false, true]);
  expect(useDiffPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]).toMatchObject({
    kind: "commit",
    sha,
  });
  expect(state.openLink).not.toHaveBeenCalled();
});

it("opens an available commit in the closed Diff pane without the pane resetting it", async () => {
  setup();
  const sha = "a".repeat(40);
  state.preview.mockResolvedValue(
    AsyncResult.success({ sources: [{ kind: "commit", headRef: sha }] }),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CommitLink />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("link", { name: "Commit" }).click();
  await vi.waitFor(() =>
    expect(useDiffPanelStore.getState().byThreadKey).toEqual({
      [scopedThreadKey(threadRef)]: { kind: "commit", sha, baseRef: null },
    }),
  );
});

it("opens a thread's pull request beside it when its project is a folder with no remote", async () => {
  setup();
  state.projects = [{ ...project, repositoryIdentity: null }];
  await using screen = await render(
    <AppAtomRegistryProvider>
      <ThreadPullRequestLink />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("link", { name: "Pull request" }).click();
  expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]).toMatchObject({
    isOpen: true,
    surfaces: [{ kind: "pull-request", projectId: "project", number: 86 }],
  });
  expect(state.openLink).not.toHaveBeenCalled();
});

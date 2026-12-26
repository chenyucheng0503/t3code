import { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestCompareDiffResult } from "@t3tools/contracts/pullRequest";
import { EnvironmentHttpConnectionNotReadyError } from "@t3tools/client-runtime/state/pull-requests";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { useComposerDraftStore } from "~/composerDraftStore";
import { render } from "../../../test/render";
import { CompareDiffPanel } from "./CompareDiffPanel";
import "~/index.css";

const url = "https://code.byted.org/ad/nora/compare/main...topic";
const mock = vi.hoisted(() => ({ calls: [] as (string | undefined)[], mode: "diff" }));
vi.mock(import("~/lib/observeIntersection"), async (original) => {
  const base = await original();
  return {
    observeIntersection: (...args) =>
      mock.mode === "paged" && args[2]?.rootMargin === "240px"
        ? () => {}
        : base.observeIntersection(...args),
  };
});
vi.mock(import("~/state/pullRequests"), async (original) => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const Cause = await import("effect/Cause");
  const atom = Atom.family((key: string) =>
    Atom.make(() => {
      const [mode, path, cursor] = JSON.parse(key) as [string, string | null, string | null];
      mock.calls.push(path ?? cursor ?? undefined);
      if (mode === "error")
        return AsyncResult.failure<
          PullRequestCompareDiffResult,
          EnvironmentHttpConnectionNotReadyError
        >(
          Cause.fail(
            new EnvironmentHttpConnectionNotReadyError({ message: "connection unavailable" }),
          ),
        );
      const empty = mode === "empty";
      const patch = (name: string, line: string) =>
        [
          `diff --git a/${name} b/${name}`,
          `--- a/${name}`,
          `+++ b/${name}`,
          "@@ -1 +1 @@",
          "-old",
          "+" + line,
          "",
        ].join("\n");
      if (mode === "paged" || mode === "auto") {
        const first = !cursor && !path;
        const lines = Array.from({ length: 200 }, (_, index) => "+" + index);
        const firstPatch = [
          "diff --git a/a.ts b/a.ts",
          "--- a/a.ts",
          "+++ b/a.ts",
          "@@ -0,0 +1,200 @@",
          ...lines,
          "",
        ].join("\n");
        return AsyncResult.success<PullRequestCompareDiffResult>({
          patch: first
            ? mode === "auto"
              ? patch("a.ts", "firstChange")
              : firstPatch
            : patch("later.ts", "laterChange"),
          truncated: false,
          nextCursor: first ? "1" : null,
          changedFiles: 2,
          additions: 201,
          deletions: 1,
          baseRef: "main",
          headRef: "topic",
          straight: false,
          url,
          ...(first && {
            fileStats: [
              { path: "a.ts", changeType: "added", additions: 200, deletions: 0 },
              { path: "later.ts", changeType: "modified", additions: 1, deletions: 1 },
            ],
          }),
        });
      }
      return AsyncResult.success<PullRequestCompareDiffResult>({
        patch: empty
          ? ""
          : path
            ? patch(path, "largeNew")
            : patch("a.ts", "smallNew") + "diff --git a/large.ts b/large.ts\n",
        truncated: !empty && !path,
        nextCursor: null,
        changedFiles: empty ? 0 : 2,
        additions: empty ? 0 : 18,
        deletions: empty ? 0 : 5,
        straight: false,
        baseRef: "main",
        headRef: "topic",
        url,
        omittedFileStats: empty || path ? [] : [{ path: "large.ts", additions: 17, deletions: 4 }],
        withheldFilesReadable: true,
      });
    }),
  );
  const base = await original();
  return {
    ...base,
    pullRequestEnvironment: {
      ...base.pullRequestEnvironment,
      compareDiff: ({ input }) => atom(JSON.stringify([mock.mode, input.path, input.cursor])),
    },
  };
});

const surface = {
  kind: "compare",
  id: "compare:test",
  projectId: "folder",
  host: "code.byted.org",
  repository: "ad/nora",
  repositoryUrl: "https://code.byted.org/ad/nora",
  baseRef: "main",
  headRef: "topic",
  url,
} as const;
const thread = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("compare-test"),
};
const panel = (
  <CompareDiffPanel
    surface={surface}
    environmentId={thread.environmentId}
    composerDraftTarget={thread}
  />
);
it("reveals the patch from the file tree, with host counts and a one-file load for withheld content", async () => {
  mock.mode = "diff";
  mock.calls = [];
  const container = document.createElement("div");
  container.className = "h-[700px] w-[1000px]";
  await using screen = await render(panel, { container });
  await expect.element(screen.getByRole("heading", { name: "main...topic" })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "ad/nora" }))
    .toHaveAttribute("href", surface.repositoryUrl);
  await expect.element(screen.getByLabelText("receives changes from")).toBeVisible();
  await expect.element(screen.getByText("+18", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("-5", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Show file tree" }).click();
  const tree = screen.getByLabelText("Changed files");
  await expect.element(tree.getByTitle("+1 -1")).toBeVisible();
  await expect.element(tree.getByTitle("+17 -4")).toBeVisible();
  await tree.getByTitle("+1 -1").click();
  await expect.element(screen.getByText("smallNew", { exact: true })).toBeVisible();
  const root = screen.getByText("smallNew", { exact: true }).element().getRootNode() as ShadowRoot;
  await userEvent.click(root.querySelector<HTMLElement>('[data-column-number="1"]')!);
  await screen
    .getByRole("textbox", { name: "Comment on lines a.ts:1" })
    .fill("Explain this change");
  await screen.getByRole("button", { name: "Add to agent" }).click();
  const draft = useComposerDraftStore.getState().getComposerDraft(thread);
  expect(draft?.prompt).toContain("Explain this change");
  expect(draft?.reviewComments).toMatchObject([{ filePath: "a.ts", sectionTitle: "main...topic" }]);
  expect(mock.calls).not.toContain("large.ts");
  await tree.getByTitle("+17 -4").click();
  await screen.getByRole("button", { name: "Load diff" }).click();
  await expect.element(screen.getByText("largeNew", { exact: true })).toBeVisible();
  expect(mock.calls).toContain("large.ts");
  await screen.getByRole("button", { name: "Hide file tree" }).click();
});
it("shows the empty comparison and a retryable host error", async () => {
  mock.mode = "empty";
  await using screen = await render(panel);
  await expect.element(screen.getByText("No file changes.")).toBeVisible();
  mock.mode = "error";
  await screen.rerender(
    <CompareDiffPanel key="error" surface={surface} environmentId={EnvironmentId.make("local")} />,
  );
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect
    .element(screen.getByRole("status").getByRole("link", { name: "Open on Codebase" }))
    .toHaveAttribute("href", url);
});

it("lists the complete comparison and reveals an unloaded file before paging without duplicating it", async () => {
  mock.mode = "paged";
  mock.calls = [];
  const container = document.createElement("div");
  container.className = "h-[500px] w-[1000px]";
  await using screen = await render(panel, { container });
  await screen.getByRole("button", { name: "Show file tree" }).click();
  const tree = screen.getByLabelText("Changed files");
  await expect.element(tree.getByTitle("+200 -0")).toBeVisible();
  await expect.element(tree.getByTitle("+1 -1")).toBeVisible();
  expect(mock.calls).not.toContain("1");
  await tree.getByTitle("+1 -1").click();
  await expect.element(screen.getByText("laterChange", { exact: true })).toBeVisible();
  await expect
    .poll(() => {
      const line = screen
        .getByText("laterChange", { exact: true })
        .element()
        .getBoundingClientRect();
      return (
        line.top >= container.getBoundingClientRect().top &&
        line.bottom <= container.getBoundingClientRect().bottom
      );
    })
    .toBe(true);
  expect(mock.calls).toContain("later.ts");
  await screen.getByRole("button", { name: "Load more files" }).last().click();
  await expect.poll(() => mock.calls.includes("1")).toBe(true);
  await expect
    .element(screen.getByRole("button", { name: "Load more files" }))
    .not.toBeInTheDocument();
  expect(screen.getByText("laterChange", { exact: true }).all()).toHaveLength(1);
  await screen.getByRole("button", { name: "Hide file tree" }).click();
});

it("loads the next page when the footer enters the viewport", async () => {
  mock.mode = "auto";
  mock.calls = [];
  const container = document.createElement("div");
  container.className = "h-[700px] w-[1000px]";
  await using screen = await render(panel, { container });
  await expect.poll(() => mock.calls.includes("1")).toBe(true);
  await expect
    .element(screen.getByRole("button", { name: "Load more files" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Show file tree" }).click();
  await screen.getByLabelText("Changed files").getByTitle("+1 -1").click();
  await expect.element(screen.getByText("laterChange", { exact: true })).toBeVisible();
  expect(mock.calls).not.toContain("later.ts");
});

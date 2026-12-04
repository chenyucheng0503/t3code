import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { MessageId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  collectAssistantCitations,
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Its own file: after other app tests, the shell never lists the second thread, so the switch would remount the view.
it("an unsaved citation comment survives leaving the thread and coming back", async () => {
  const cited = threadWithHistory("thread-citation-cited", 1);
  const empty = threadWithHistory("thread-citation-empty", 1);
  using _environment = installFakeEnvironment([cited, empty]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const citation = {
    version: 1 as const,
    environmentId: ENVIRONMENT_ID,
    threadId: cited.id,
    messageId: MessageId.make("thread-citation-cited-assistant-0"),
    text: "Answer 0",
    start: 0,
    end: 8,
    prefix: "",
    suffix: "",
  };
  const citedRef = scopeThreadRef(ENVIRONMENT_ID, cited.id);
  useComposerDraftStore
    .getState()
    .setPrompt(citedRef, `See ${serializeAssistantCitation(citation)} `);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${cited.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  // Before the shell lists the next thread, its route remounts the view.
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(
        environmentThreadShells.quietThreadShellAtom(scopeThreadRef(ENVIRONMENT_ID, empty.id)),
      ),
    ).not.toBeNull(),
  );
  const comment = page.getByLabelText("Comment on selected text");
  await userEvent.click(page.getByRole("button", { name: "Add comment to citation" }));
  await expect.element(comment).toHaveFocus();
  await userEvent.keyboard("check this");

  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${empty.id}` }));
  await expect.element(page.getByText("Answer 0 for thread-citation-empty.")).toBeVisible();
  await expect.element(page.getByText("Ask anything. @ files, $ skills, / commands")).toBeVisible();
  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${cited.id}` }));

  expect(useComposerDraftStore.getState().getComposerDraft(citedRef)?.prompt).toBe(
    `See ${serializeAssistantCitation(withAssistantCitationComment(citation, "check this"))} `,
  );
  await userEvent.click(page.getByRole("button", { name: "Edit citation comment" }));
  await expect.element(comment).toHaveValue("check this");
});

it("an unsaved citation comment survives going back to a new-thread draft", async () => {
  const cited = threadWithHistory("thread-citation-remount", 1);
  using _environment = installFakeEnvironment([cited]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const citation = {
    version: 1 as const,
    environmentId: ENVIRONMENT_ID,
    threadId: cited.id,
    messageId: MessageId.make("thread-citation-remount-assistant-0"),
    text: "Answer 0",
    start: 0,
    end: 8,
    prefix: "",
    suffix: "",
  };
  const citedRef = scopeThreadRef(ENVIRONMENT_ID, cited.id);
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(citedRef, `See ${serializeAssistantCitation(citation)} `);
  const draftId = DraftId.make("draft-citation-remount");
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-citation-remount-draft"),
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${cited.id}` }));
  await expect.element(page.getByText("Answer 0 for thread-citation-remount.")).toBeVisible();
  const comment = page.getByLabelText("Comment on selected text");
  await userEvent.click(page.getByRole("button", { name: "Add comment to citation" }));
  await expect.element(comment).toHaveFocus();
  await userEvent.keyboard("check this");

  // The draft route remounts the composer instead of switching the editor's draft.
  await act(() => router.history.back());
  await expect
    .element(page.getByText("Answer 0 for thread-citation-remount."))
    .not.toBeInTheDocument();
  await act(() => router.history.forward());

  expect(useComposerDraftStore.getState().getComposerDraft(citedRef)?.prompt).toBe(
    `See ${serializeAssistantCitation(withAssistantCitationComment(citation, "check this"))} `,
  );
  await userEvent.click(page.getByRole("button", { name: "Edit citation comment" }));
  await expect.element(comment).toHaveValue("check this");
});

it("Side Quote reuses only the visible active side chat and focuses the appended citation", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("side-quote-parent", 2);
  using _environment = installFakeEnvironment([parent], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus(router) };
  const text = (index: number) => `Answer ${index} for ${parent.id}.`;
  const pane = screen.getByTestId("side-thread-pane");
  const editor = pane.getByTestId("composer-editor");
  const chips = editor.getByRole("link", { name: /View cited assistant text/ });
  const forks = () => dispatchedCommands().filter((c) => c.type === "thread.fork");
  const sendQuote = async (index: number, count: number, shortcut = false) => {
    await userEvent.tripleClick(screen.getByText(text(index), { exact: true }));
    const side = page.getByRole("button", { name: "Quote selection in side chat" });
    await expect.element(side).toBeVisible();
    if (shortcut) await userEvent.keyboard("{Control>}e{/Control}");
    else await side.click();
    await expect.element(chips).toHaveLength(count);
    await expect.element(editor).toHaveFocus();
    const active = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      parentRef,
    );
    if (active?.kind !== "thread") throw new Error("Expected the side chat to be active");
    return scopeThreadRef(ENVIRONMENT_ID, active.threadId);
  };

  const first = await sendQuote(0, 1, true);
  const prompt = (target: typeof first) =>
    useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
  const firstPrompt = prompt(first);
  expect(collectAssistantCitations(firstPrompt)[0]?.citation).toMatchObject({
    threadId: parent.id,
    messageId: `${parent.id}-assistant-0`,
    text: expect.stringContaining(text(0)),
  });
  await userEvent.keyboard("existing draft");
  expect(prompt(first)).toBe(firstPrompt + "existing draft");
  expect(await sendQuote(1, 2)).toEqual(first);
  expect(forks()).toHaveLength(1);
  const quoted = collectAssistantCitations(prompt(first));
  expect(quoted.map((item) => item.citation.text.trimEnd())).toEqual([text(0), text(1)]);
  await userEvent.keyboard("question");
  expect(prompt(first)).toBe(
    firstPrompt + "existing draft " + serializeAssistantCitation(quoted[1]!.citation) + " question",
  );
  await chips.last().click();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(text(1)),
  );

  await act(() => useRightPanelStore.getState().close(parentRef));
  await expect.element(editor).not.toBeInTheDocument();
  const second = await sendQuote(0, 1);
  expect(second.threadId).not.toBe(first.threadId);
  await act(() => useRightPanelStore.getState().open(parentRef, "diff"));
  await expect.element(editor).not.toBeInTheDocument();
  const third = await sendQuote(1, 1);
  expect(new Set([first.threadId, second.threadId, third.threadId]).size).toBe(3);
  expect(forks()).toHaveLength(3);
  expect(
    collectAssistantCitations(prompt(second)).map((item) => item.citation.text.trimEnd()),
  ).toEqual([text(0)]);
  expect(
    collectAssistantCitations(prompt(third)).map((item) => item.citation.text.trimEnd()),
  ).toEqual([text(1)]);
});

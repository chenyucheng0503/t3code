import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  collectAssistantCitations,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { getRouter } from "~/router";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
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

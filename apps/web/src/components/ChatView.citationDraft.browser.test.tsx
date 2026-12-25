import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useThreadFindStore } from "~/components/chat/threadFindStore";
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
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("Cmd+E on macOS opens a side chat draft citing the selected assistant text", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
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
  const text = `Answer 0 for ${parent.id}.`;
  const pane = screen.getByTestId("side-thread-pane");
  const editor = pane.getByTestId("composer-editor");
  const chips = editor.getByRole("link", { name: /View cited assistant text/ });
  const forks = () => dispatchedCommands().filter((c) => c.type === "thread.fork");

  await userEvent.tripleClick(screen.getByText(text, { exact: true }));
  const side = page.getByRole("button", { name: "Ask in side chat" });
  await expect.element(side).toBeVisible();
  await userEvent.keyboard("{Meta>}e{/Meta}");
  await expect.element(chips).toHaveLength(1);
  expect(forks()).toHaveLength(1);
  expect(useThreadFindStore.getState().seed).toBeNull();

  const active = selectActiveRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    parentRef,
  );
  if (active?.kind !== "thread") throw new Error("Expected the side chat to be active");
  const sideRef = scopeThreadRef(ENVIRONMENT_ID, active.threadId);
  const sidePrompt = useComposerDraftStore.getState().getComposerDraft(sideRef)?.prompt ?? "";
  expect(collectAssistantCitations(sidePrompt)[0]?.citation).toMatchObject({
    threadId: parent.id,
    messageId: `${parent.id}-assistant-0`,
    text: expect.stringContaining(text),
  });
});

it("Cmd+E toggles inline code when composer text is selected, and opens a blank side chat otherwise", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await page.viewport(1400, 900);
  const parent = threadWithHistory("side-chat-shortcut-parent", 2);
  using _environment = installFakeEnvironment([parent], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    composerRichTextEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${parent.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    router: false,
  });
  using _focus = { [Symbol.dispose]: startWorkspaceFocus(router) };
  const forks = () => dispatchedCommands().filter((c) => c.type === "thread.fork");

  const composer = screen.getByTestId("composer-editor");
  await userEvent.click(composer);
  await userEvent.type(composer, "hello");
  // Select the word inside the rich-text composer: Cmd+E keeps inline code formatting.
  await userEvent.tripleClick(composer.getByText("hello"));
  await userEvent.keyboard("{Meta>}e{/Meta}");
  expect(forks()).toHaveLength(0);
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(parentRef)?.prompt).toBe("`hello`"),
  );

  // Collapse the selection inside the composer: Cmd+E starts a blank side chat.
  await userEvent.keyboard("{ArrowRight}");
  await userEvent.keyboard("{Meta>}e{/Meta}");
  await expect.element(screen.getByTestId("side-thread-pane")).toBeVisible();
  expect(forks()).toHaveLength(1);
  const active = selectActiveRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    parentRef,
  );
  if (active?.kind !== "thread") throw new Error("Expected the side chat to be active");
  const sideRef = scopeThreadRef(ENVIRONMENT_ID, active.threadId);
  expect(useComposerDraftStore.getState().getComposerDraft(sideRef)?.prompt ?? "").toBe("");
});

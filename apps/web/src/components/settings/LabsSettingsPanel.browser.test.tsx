import { render } from "../../../test/render";
import {
  nextTurnSuggestionInstructions,
  DEFAULT_UNIFIED_SETTINGS,
} from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import type { ScopedSettingsPatch } from "./scopedSettings";

const state = vi.hoisted(() => ({
  mixed: false,
  promptSuggestionInstructions: "",
  updateSettings: vi.fn<(patch: ScopedSettingsPatch) => void>(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    promptSuggestionInstructions: state.promptSuggestionInstructions,
  })) as never,
  useScopedSettingsMixed: () => state.mixed,
  useUpdateScopedSettings: () => state.updateSettings,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsRow: ({ control, children, resetAction }) => (
    <div>
      {control}
      {children}
      {resetAction}
    </div>
  ),
}));

import { SettingsScopeProvider } from "./SettingsScopeContext";

import { PromptSuggestionInstructionsRow } from "./LabsSettingsPanel";

it("edits the built-in suggestion prompt and restores it by clearing or resetting", async () => {
  state.promptSuggestionInstructions = "";
  state.mixed = false;
  state.updateSettings.mockReset().mockImplementation((patch) => {
    state.promptSuggestionInstructions = patch.promptSuggestionInstructions ?? "";
  });
  const row = () => (
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <PromptSuggestionInstructionsRow />
    </SettingsScopeProvider>
  );
  await using screen = await render(row(), {
    router: "/settings/labs",
  });
  const field = page.getByRole("textbox", { name: "Prompt suggestion instructions" });
  const reset = page.getByRole("button", { name: "Reset prompt suggestion instructions" });
  await expect.element(field).toHaveValue(nextTurnSuggestionInstructions);
  await expect.element(reset).not.toBeInTheDocument();
  for (const restore of ["clear", "reset", "default"]) {
    await field.fill("  Predict a question.  ");
    await userEvent.tab();
    expect(state.updateSettings).toHaveBeenLastCalledWith({
      promptSuggestionInstructions: "Predict a question.",
    });
    await screen.rerender(row());
    await expect.element(reset).toBeVisible();
    if (restore === "reset") await reset.click();
    else {
      await field.fill(restore === "clear" ? "" : nextTurnSuggestionInstructions);
      await userEvent.tab();
    }
    expect(state.updateSettings).toHaveBeenLastCalledWith({ promptSuggestionInstructions: "" });
    await screen.rerender(row());
    await expect.element(field).toHaveValue(nextTurnSuggestionInstructions);
    await expect.element(reset).not.toBeInTheDocument();
  }
});

import "~/index.css";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import {
  __setClientSettingsForTests,
  __resetClientSettingsPersistenceForTests,
  getClientSettings,
} from "../../hooks/useSettings";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { SettingsScopeProvider } from "./SettingsScopeContext";

vi.mock(import("./TypographySettings"), () => ({ TypographySection: () => <div /> }));

it("saves the Codex credit preference and restores its default", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
        <AppearanceSettingsPanel />
      </SettingsScopeProvider>,
    );
    const toggle = screen.getByRole("switch", { name: "Show Codex credits" });
    await expect.element(toggle).not.toBeChecked();
    await toggle.click();
    await expect.element(toggle).toBeChecked();
    expect(getClientSettings().showCodexCredits).toBe(true);
    await screen.getByRole("button", { name: "Reset Codex credit display to default" }).click();
    await expect.element(toggle).not.toBeChecked();
    expect(getClientSettings().showCodexCredits).toBe(false);
  } finally {
    __resetClientSettingsPersistenceForTests();
  }
});

it("saves the composer prism preference and restores its default", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
        <AppearanceSettingsPanel />
      </SettingsScopeProvider>,
    );
    const toggle = screen.getByRole("switch", { name: "Composer prism glow" });
    await expect.element(toggle).toBeChecked();
    await toggle.click();
    await expect.element(toggle).not.toBeChecked();
    expect(getClientSettings().composerPrismGlowEnabled).toBe(false);
    await screen.getByRole("button", { name: "Reset composer prism glow to default" }).click();
    await expect.element(toggle).toBeChecked();
    expect(getClientSettings().composerPrismGlowEnabled).toBe(true);
  } finally {
    __resetClientSettingsPersistenceForTests();
  }
});

it("defaults thread details to hidden and lets the user toggle and reset it", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
        <AppearanceSettingsPanel />
      </SettingsScopeProvider>,
    );
    const toggle = screen.getByRole("switch", { name: "Show thread details by default" });
    await expect.element(toggle).not.toBeChecked();
    expect(getClientSettings().threadDetailsDefaultOpen).toBe(false);
    await toggle.click();
    await expect.element(toggle).toBeChecked();
    expect(getClientSettings().threadDetailsDefaultOpen).toBe(true);
    await screen.getByRole("button", { name: "Reset default thread details visibility" }).click();
    await expect.element(toggle).not.toBeChecked();
    expect(getClientSettings().threadDetailsDefaultOpen).toBe(false);
  } finally {
    __resetClientSettingsPersistenceForTests();
  }
});

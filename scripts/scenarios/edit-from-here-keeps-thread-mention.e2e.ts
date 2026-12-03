import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Undo to this point puts a sent message back with its thread mention",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("demo");
    await t3.thread({ project, title: "Release notes", messages: ["Draft the notes"] });
    const thread = await t3.thread({ project, title: "Review work", messages: ["Start"] });
    await t3.open(thread);

    const composer = screen.getByRole("textbox");
    await composer.pressSequentially("Review @Release");
    await screen.getByRole("option", "Release notes", { exact: false }).tap();
    await expect(composer).toContainText("Release notes");
    await browser.keyboard.press("Enter");

    // The seeded message came from the CLI, which the timeline attributes to an agent: only the
    // message sent here offers Undo to this point.
    const undo = screen.getByRole("button", "Undo to this point");
    await expect(undo).toHaveCount(1, { timeout: 60_000 });
    await expect(undo).toBeEnabled({ timeout: 60_000 });
    await undo.tap();

    await expect(composer).toContainText("Review");
    await app.screenshot("restored-draft");
    await expect(composer).toContainText("Release notes");
  },
);

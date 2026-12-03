import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test("Undo restores the prompt in Portuguese (Brazil)", WEB, async ({ t3, browser, screen }) => {
  const project = await t3.project("demo");
  const thread = await t3.thread({ project, title: "Review work", messages: ["Start"] });

  await t3.open("/settings/general");
  await screen.getByLabel("Language", { exact: true }).tap();
  await screen.getByText("Português (Brasil)", { exact: true }).tap();
  await screen.getByLabel("Idioma", { exact: true }).waitFor();

  await t3.open(thread);
  const composer = screen.getByRole("textbox");
  await composer.pressSequentially("Review the changes");
  await browser.keyboard.press("Enter");

  const undo = screen.getByRole("button", "Desfazer até aqui");
  await expect(undo).toBeEnabled({ timeout: 60_000 });
  await undo.tap();
  await expect(composer).toContainText("Review the changes");
});

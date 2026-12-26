import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerCommandMenu, type ComposerCommandItem } from "./ComposerCommandMenu";

const tooltipText = () =>
  document.querySelector('[data-slot="tooltip-popup"]:not([data-ending-style])')?.textContent ??
  null;

it("groups recent threads above files and shows a clipped title on highlight", async () => {
  const environmentId = EnvironmentId.make("menu");
  const thread: ComposerCommandItem = {
    type: "thread",
    id: "thread:menu:long",
    thread: { environmentId, threadId: ThreadId.make("long") },
    label: "一个需要完整显示在提示框中的很长的中文会话标题".repeat(3),
    description: "Thread",
  };
  const file: ComposerCommandItem = {
    type: "path",
    id: "path:file:notes.md",
    path: "notes.md",
    pathKind: "file",
    searchTarget: { environmentId, cwd: "/", query: "" },
    label: "notes.md",
    description: "",
  };
  const select = vi.fn();
  function Picker() {
    const composerFormRef = useRef<HTMLFormElement>(null);
    const [active, setActive] = useState<string | null>(file.id);
    return (
      <div className="w-80">
        <ComposerCommandMenu
          listId="mentions"
          composerFormRef={composerFormRef}
          onDismiss={() => {}}
          items={[thread, file]}
          triggerKind="path"
          isBarePathTrigger
          resolvedTheme="light"
          isLoading={false}
          activeItemId={active}
          onHighlightedItemChange={setActive}
          onSelect={select}
        />
      </div>
    );
  }
  await using screen = await render(<Picker />);
  const recent = screen.getByRole("group", { name: "Recent Threads" });
  const files = screen.getByRole("group", { name: "Files and folders" });
  const row = recent.getByRole("option");
  await expect.element(files.getByRole("option")).toHaveTextContent("notes.md");
  expect(recent.element().getBoundingClientRect().top).toBeLessThan(
    files.element().getBoundingClientRect().top,
  );
  const title = row.getByText(thread.label).element();
  expect(title.clientWidth).toBeGreaterThan(row.element().clientWidth / 2);
  expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
  await userEvent.hover(row);
  await expect.element(row).toHaveAttribute("aria-selected", "true");
  await vi.waitFor(() => expect(tooltipText()).toBe(thread.label));
  await userEvent.click(row);
  expect(select).toHaveBeenCalledWith(thread);
  await userEvent.hover(files.getByRole("option"));
  await vi.waitFor(() => expect(tooltipText()).toBeNull());
});

const UNAVAILABLE = "Pull requests are not available for this project.";

function Composer() {
  const composerFormRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button type="button">Conversation</button>
      <form ref={composerFormRef}>
        <textarea aria-label="Message" defaultValue="#" />
      </form>
      {open && (
        <ComposerCommandMenu
          listId="composer-suggestions"
          composerFormRef={composerFormRef}
          items={[]}
          resolvedTheme="light"
          isLoading={false}
          triggerKind="pull-request"
          emptyStateText={UNAVAILABLE}
          activeItemId={null}
          onHighlightedItemChange={() => {}}
          onSelect={() => {}}
          onDismiss={() => setOpen(false)}
        />
      )}
    </div>
  );
}

it("closes on a click outside the drawer and the composer, and stays open on clicks inside them", async () => {
  await using _ = await render(<Composer />);
  const notice = page.getByText(UNAVAILABLE);

  await notice.click();
  await page.getByRole("textbox", { name: "Message" }).click();
  await expect.element(notice).toBeVisible();

  await page.getByRole("button", { name: "Conversation" }).click();
  await expect.element(notice).not.toBeInTheDocument();
});

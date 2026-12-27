import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { dismissContextMenu, showContextMenuFallback } from "~/contextMenuFallback";
import { act, fakeTimers, render } from "../../../test/render";
import { Sidebar, SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "./sidebar";
import { SIDEBAR_HOVER_CLOSE_DELAY_MS, SIDEBAR_HOVER_OPEN_DELAY_MS } from "./sidebarState";

function SidebarLayoutProbe() {
  return <p>{useSidebar().isMobile ? "Narrow layout" : "Wide layout"}</p>;
}

it("restores collapsed and expanded desktop state after remounting", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_persistence_test";
  localStorage.removeItem(storageKey);
  const layout = () => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
    </SidebarProvider>
  );
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  }
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(trigger);
  }
  await using screen = await render(layout(), { router: false /* no routes involved */ });
  await expect
    .element(screen.getByRole("button", { name: "Toggle Sidebar" }))
    .toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});

it("does not reopen the narrow sidebar after the window was widened", async () => {
  await page.viewport(504, 892);
  await using screen = await render(
    <SidebarProvider>
      <SidebarTrigger />
      <SidebarLayoutProbe />
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");

  await page.viewport(1440, 900);
  await expect.element(screen.getByText("Wide layout")).toBeVisible();
  await page.viewport(504, 892);
  await expect.element(screen.getByText("Narrow layout")).toBeVisible();
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
});

function HoverTestControl() {
  const { notifyHoverControlEnter, notifyHoverControlLeave } = useSidebar();
  return (
    <div
      data-sidebar-control=""
      onPointerEnter={notifyHoverControlEnter}
      onPointerLeave={notifyHoverControlLeave}
    >
      <SidebarTrigger />
    </div>
  );
}

function dispatchMousePointer(
  target: Element,
  type: "pointerenter" | "pointerleave",
  relatedTarget: Element | null = null,
) {
  target.dispatchEvent(
    new PointerEvent(type === "pointerenter" ? "pointerover" : "pointerout", {
      bubbles: true,
      pointerType: "mouse",
      relatedTarget,
    }),
  );
}

describe("hover-to-reveal sidebar", () => {
  it("opens on left-edge hover without shifting layout and hides after pointer leaves", async () => {
    await page.viewport(1280, 800);
    using _timers = fakeTimers();
    await using screen = await render(
      <SidebarProvider defaultOpen={false} hoverReveal>
        <Sidebar side="left" collapsible="offcanvas">
          <button type="button">Thread A</button>
        </Sidebar>
        <SidebarInset>
          <button type="button">Main action</button>
        </SidebarInset>
        <HoverTestControl />
      </SidebarProvider>,
      { router: false /* no routes involved */ },
    );

    const wrapper = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
    const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar"]')!;
    const gap = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')!;
    const container = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-container"]',
    )!;
    const control = screen.container.querySelector<HTMLElement>("[data-sidebar-control]")!;
    const mainButton = screen.getByRole("button", { name: "Main action" }).element();

    expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed");
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);
    expect(sidebar.hasAttribute("inert")).toBe(true);
    expect(gap.getBoundingClientRect().width).toBe(0);

    const hoverZone = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-hover-zone"]',
    )!;
    expect(hoverZone).not.toBeNull();

    // Quick edge pass-through before the open delay should not trigger peek.
    await act(async () => {
      dispatchMousePointer(hoverZone, "pointerenter");
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_OPEN_DELAY_MS - 10);
      dispatchMousePointer(hoverZone, "pointerleave", mainButton);
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_OPEN_DELAY_MS * 2);
    });
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);

    // Sustained hover on the left edge opens the overlay while keeping layout collapsed.
    await act(async () => {
      dispatchMousePointer(hoverZone, "pointerenter");
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_OPEN_DELAY_MS);
    });
    expect(wrapper.getAttribute("data-sidebar-peeking")).toBe("true");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed");
    expect(sidebar.getAttribute("data-peeking")).toBe("true");
    expect(sidebar.hasAttribute("inert")).toBe(false);
    expect(gap.getBoundingClientRect().width).toBe(0);

    // Moving onto the top-left sidebar control keeps the peek open.
    await act(async () => {
      dispatchMousePointer(container, "pointerleave", control);
      dispatchMousePointer(control, "pointerenter", container);
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_CLOSE_DELAY_MS + 50);
    });
    expect(wrapper.getAttribute("data-sidebar-peeking")).toBe("true");

    // Moving out to main content hides the peek after the grace delay.
    await act(async () => {
      dispatchMousePointer(control, "pointerleave", mainButton);
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_CLOSE_DELAY_MS);
    });
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);
    expect(sidebar.hasAttribute("inert")).toBe(true);
  });

  it("stays open for focused inputs and context menus, dismisses on outside click, and pins on trigger click", async () => {
    await page.viewport(1280, 800);
    using _timers = fakeTimers();
    await using screen = await render(
      <SidebarProvider defaultOpen={false} hoverReveal>
        <Sidebar side="left" collapsible="offcanvas">
          <input aria-label="Sidebar filter" type="text" />
        </Sidebar>
        <SidebarInset>
          <button type="button">Main action</button>
        </SidebarInset>
        <HoverTestControl />
      </SidebarProvider>,
      { router: false /* no routes involved */ },
    );

    const wrapper = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
    const container = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-container"]',
    )!;
    const mainButton = screen.getByRole("button", { name: "Main action" }).element();

    const openViaHover = async () => {
      const hoverZone = screen.container.querySelector<HTMLElement>(
        '[data-slot="sidebar-hover-zone"]',
      )!;
      await act(async () => {
        dispatchMousePointer(hoverZone, "pointerenter");
        await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_OPEN_DELAY_MS);
      });
      expect(wrapper.getAttribute("data-sidebar-peeking")).toBe("true");
    };

    // Focused input inside the peeking sidebar prevents auto-close until blur.
    await openViaHover();
    const filterInput = screen.getByRole("textbox", { name: "Sidebar filter" }).element();
    await act(async () => {
      (filterInput as HTMLInputElement).focus();
      dispatchMousePointer(container, "pointerleave", mainButton);
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_CLOSE_DELAY_MS + 50);
    });
    expect(wrapper.getAttribute("data-sidebar-peeking")).toBe("true");

    await act(async () => {
      (filterInput as HTMLInputElement).blur();
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_CLOSE_DELAY_MS);
    });
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);

    // An open context menu prevents auto-close until dismissed.
    await openViaHover();
    const menuPromise = showContextMenuFallback([{ id: "pin", label: "Pin" }], { x: 24, y: 24 });
    try {
      await act(async () => {
        dispatchMousePointer(container, "pointerleave", mainButton);
        await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_CLOSE_DELAY_MS + 50);
      });
      expect(wrapper.getAttribute("data-sidebar-peeking")).toBe("true");
    } finally {
      await act(async () => {
        dismissContextMenu(false);
        await menuPromise;
        await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_CLOSE_DELAY_MS);
      });
    }
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);

    // Clicking outside immediately dismisses the peek.
    await openViaHover();
    await act(() => {
      mainButton.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);

    // Clicking the sidebar trigger while peeking pins the sidebar open.
    await openViaHover();
    const triggerButton = screen.getByRole("button", { name: "Toggle Sidebar" }).element();
    await act(() => {
      (triggerButton as HTMLButtonElement).click();
    });
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);
  });

  it("blocks and dismisses hover reveal when blocked by an overlay", async () => {
    await page.viewport(1280, 800);
    using _timers = fakeTimers();
    const renderLayout = (blocked: boolean) => (
      <SidebarProvider defaultOpen={false} hoverReveal hoverRevealBlocked={blocked}>
        <Sidebar side="left" collapsible="offcanvas">
          <button type="button">Thread A</button>
        </Sidebar>
        <SidebarInset>
          <button type="button">Main action</button>
        </SidebarInset>
      </SidebarProvider>
    );
    await using screen = await render(renderLayout(false), {
      router: false /* no routes involved */,
    });
    const wrapper = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
    const hoverZone = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-hover-zone"]',
    )!;

    await act(async () => {
      dispatchMousePointer(hoverZone, "pointerenter");
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_OPEN_DELAY_MS);
    });
    expect(wrapper.getAttribute("data-sidebar-peeking")).toBe("true");

    await screen.rerender(renderLayout(true));
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);

    const blockedZone = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-hover-zone"]',
    )!;
    await act(async () => {
      dispatchMousePointer(blockedZone, "pointerenter");
      await vi.advanceTimersByTimeAsync(SIDEBAR_HOVER_OPEN_DELAY_MS * 2);
    });
    expect(wrapper.hasAttribute("data-sidebar-peeking")).toBe(false);
  });
});

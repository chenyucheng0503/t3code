import { ProviderDriverKind } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render, fakeTimers } from "../../../test/render";
import { ComposerPrismGlow } from "./ComposerPrismGlow";

const props = {
  enabled: true,
  draftKey: "thread-a",
  provider: ProviderDriverKind.make("codex"),
  model: "one",
};

function move(clientX: number, clientY: number) {
  window.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY }));
}

it("lights the nearest edge on approach and clears it on exit or blur", async () => {
  await using screen = await render(
    <div className="relative h-20 w-48">
      <input aria-label="Prompt" />
      <ComposerPrismGlow {...props} />
    </div>,
  );
  const rim = screen.container.querySelector<HTMLElement>(".composer-prism")!;
  const restingShadow = getComputedStyle(rim).boxShadow;
  await screen.getByRole("textbox", { name: "Prompt" }).click();
  await vi.waitFor(() => expect(getComputedStyle(rim).boxShadow).not.toBe(restingShadow));
  expect(getComputedStyle(rim, "::before").backgroundImage).toContain("radial-gradient");
  const rect = rim.getBoundingClientRect();
  for (const deactivate of [
    () => move(rect.right + 241, rect.top),
    () => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")),
    () => window.dispatchEvent(new Event("blur")),
  ]) {
    move(rect.right + 20, rect.top + 10);
    await vi.waitFor(() =>
      expect(rim.style.getPropertyValue("--composer-prism-px")).toBe(`${rect.width + 20}px`),
    );
    expect(rim.dataset.prismActive).toBe("true");
    expect(rim.style.getPropertyValue("--composer-prism-py")).toBe("10px");
    move(rect.left + 10, rect.top + 5);
    await vi.waitFor(() => expect(rim.style.getPropertyValue("--composer-prism-px")).toBe("10px"));
    deactivate();
    await vi.waitFor(() => expect(rim.dataset.prismActive).toBeUndefined());
  }
});

it("restarts a one-shot sheen only within the same thread and drops it when disabled", async () => {
  await using screen = await render(<ComposerPrismGlow {...props} />);
  using _timers = fakeTimers();
  const rim = screen.container.querySelector<HTMLElement>(".composer-prism")!;
  expect(rim.dataset.prismFlash).toBeUndefined();
  await screen.rerender(<ComposerPrismGlow {...props} model="two" />);
  expect(rim.dataset.prismFlash).toBe("true");
  vi.advanceTimersByTime(480);
  expect(rim.dataset.prismFlash).toBeUndefined();
  await screen.rerender(<ComposerPrismGlow {...props} draftKey="thread-b" />);
  expect(rim.dataset.prismFlash).toBeUndefined();
  await screen.rerender(<ComposerPrismGlow {...props} enabled={false} />);
  expect(screen.container.querySelector(".composer-prism")).toBeNull();
});

it("skips pointer tracking and model flashes with reduced motion", async () => {
  const matchMedia = window.matchMedia.bind(window);
  using _media = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) =>
      matchMedia(query === "(prefers-reduced-motion: reduce)" ? "all" : query),
    );
  using listeners = vi.spyOn(window, "addEventListener");
  await using screen = await render(<ComposerPrismGlow {...props} />);
  await screen.rerender(<ComposerPrismGlow {...props} model="two" />);
  const rim = screen.container.querySelector<HTMLElement>(".composer-prism")!;
  expect(listeners.mock.calls.some(([type]) => type === "pointermove")).toBe(false);
  expect(rim.dataset.prismFlash).toBeUndefined();
});

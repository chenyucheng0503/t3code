import { expect, it, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";
import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { composerMainSurfaceClassName, ComposerSurface } from "./ComposerSurface";
import { ComposerPrismGlow } from "./ComposerPrismGlow";

it("only subscribes in an eligible run, and pauses and releases the layers on exit", async () => {
  using focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  using listeners = vi.spyOn(window, "addEventListener");
  using docListeners = vi.spyOn(document, "addEventListener");
  await using screen = await render(<ComposerPrismGlow running={false} />, { router: false });
  expect(screen.container.childElementCount).toBe(0);
  expect(listeners.mock.calls.some(([event]) => event === "focus" || event === "blur")).toBe(false);
  expect(docListeners.mock.calls.some(([event]) => event === "visibilitychange")).toBe(false);

  using _timers = fakeTimers();
  for (const exit of ["blur", "hidden", "stop"]) {
    await screen.rerender(<ComposerPrismGlow running />);
    const overlay = screen.container.querySelector<HTMLElement>(".composer-prism")!;
    const aura = overlay.querySelector<HTMLElement>(".composer-prism-aura")!;
    const rim = overlay.querySelector<HTMLElement>(".composer-prism-rim")!;
    expect(getComputedStyle(aura).animationName).toBe("composer-prism-breathe");
    expect(getComputedStyle(rim).animationPlayState).toBe("running");

    if (exit === "stop") {
      await screen.rerender(<ComposerPrismGlow running={false} />);
    } else if (exit === "blur") {
      focused.mockReturnValue(false);
      await act(() => {
        window.dispatchEvent(new Event("blur"));
      });
    } else {
      visible.mockReturnValue("hidden");
      await act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
    expect(overlay.hasAttribute("data-fading")).toBe(true);
    expect(getComputedStyle(overlay).transitionDuration).toBe("0.22s");
    expect(getComputedStyle(aura).animationPlayState).toBe("paused");
    expect(getComputedStyle(rim).animationPlayState).toBe("paused");
    await act(() => vi.advanceTimersByTimeAsync(220));
    expect(screen.container.childElementCount).toBe(0);

    if (exit !== "stop") {
      focused.mockReturnValue(true);
      visible.mockReturnValue("visible");
      await act(() => {
        if (exit === "blur") window.dispatchEvent(new Event("focus"));
        else document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(screen.container.querySelector(".composer-prism")).not.toBeNull();
    }
  }
  expect(listeners.mock.calls.some(([event]) => event === "pointermove")).toBe(false);
});

it("keeps just a static visible rim under reduced motion", async () => {
  using _focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const session = cdp();
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    await using screen = await render(<ComposerPrismGlow running />);
    const rim = screen.container.querySelector<HTMLElement>(".composer-prism-rim")!;
    const aura = screen.container.querySelector<HTMLElement>(".composer-prism-aura")!;
    expect(getComputedStyle(aura).display).toBe("none");
    expect(getComputedStyle(rim).animationName).toBe("none");
    expect(Number(getComputedStyle(rim).opacity)).toBeGreaterThan(0);
    using _timers = fakeTimers();
    await screen.rerender(<ComposerPrismGlow running={false} />);
    await act(() => vi.advanceTimersByTimeAsync(220));
    expect(screen.container.childElementCount).toBe(0);
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }
});

it("extends the halo beyond the rounded surface without clipping or growing the composer", async () => {
  using _focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const composer = (running: boolean) => (
    <ComposerSurface.Shell>
      <ComposerSurface.Host>
        <div data-chat-composer-main-surface="true" className={composerMainSurfaceClassName()}>
          <ComposerPrismGlow running={running} />
          <div className="h-12" />
        </div>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
  await using screen = await render(composer(false));
  const main = screen.container.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const initial = main.getBoundingClientRect();
  await screen.rerender(composer(true));
  const overlay = main.querySelector<HTMLElement>(".composer-prism")!;
  const aura = overlay.querySelector<HTMLElement>(".composer-prism-aura")!;
  expect(main.getBoundingClientRect().toJSON()).toEqual(initial.toJSON());
  expect(aura.getBoundingClientRect().left).toBe(initial.left - 2);
  expect(getComputedStyle(aura).filter).toBe("blur(6px)");
  expect(getComputedStyle(overlay).borderRadius).toBe(getComputedStyle(main).borderRadius);
  for (const surface of screen.container.querySelectorAll(
    "[data-slot], [data-chat-composer-main-surface]",
  )) {
    expect(getComputedStyle(surface).overflow).toBe("visible");
  }
});

import { useEffect, useState, useSyncExternalStore } from "react";

const inactive = () => false;
const skipSubscription = () => () => {};

function foreground() {
  return document.visibilityState === "visible" && document.hasFocus();
}

function subscribeToForeground(onChange: () => void) {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  document.addEventListener("visibilitychange", onChange, options);
  window.addEventListener("focus", onChange, options);
  window.addEventListener("blur", onChange, options);
  return () => controller.abort();
}

export function ComposerPrismGlow({ running }: { running: boolean }) {
  const active = useSyncExternalStore(
    running ? subscribeToForeground : skipSubscription,
    running ? foreground : inactive,
    inactive,
  );
  const [mounted, setMounted] = useState(active);
  if (active && !mounted) setMounted(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the fading layers even if a hidden document never delivers transitionend.
  useEffect(() => {
    if (active || !mounted) return;
    const timer = window.setTimeout(() => setMounted(false), 220);
    return () => window.clearTimeout(timer);
  }, [active, mounted]);

  if (!mounted) return null;
  return (
    <div
      aria-hidden="true"
      data-fading={!active || undefined}
      className="composer-prism pointer-events-none absolute -inset-[2px] rounded-[inherit] transition-opacity duration-220 ease-out data-fading:opacity-0 in-data-[thread-context-over]:invisible in-data-[composer-file-over]:invisible"
    >
      <span className="composer-prism-aura absolute inset-0 rounded-[inherit] motion-reduce:hidden" />
      <span className="composer-prism-rim absolute inset-px rounded-[inherit]" />
    </div>
  );
}

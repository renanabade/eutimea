import { useSyncExternalStore } from "react";

function subscribe(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
  return () => observer.disconnect();
}

function isDark() {
  return document.documentElement.dataset.mode === "dark";
}

/** Uses the same resolved mode that paints the public page, including its initial boot. */
export function useResolvedMode(): "light" | "dark" {
  return useSyncExternalStore(subscribe, isDark, () => false) ? "dark" : "light";
}

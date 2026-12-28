// src/lib/overlayPresence.ts: which windows over the screen are open now (streak celebration, redesign notice,
// tour). A notice that can wait (what's new) checks this so it does not open on top of another and waits for the
// next clean load.
import { useEffect, useSyncExternalStore } from "react";

const open = new Set<symbol>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

/** Marks a window as open; returns the function that unmarks it. */
export function markOverlayOpen(): () => void {
  const token = Symbol("overlay");
  open.add(token);
  emit();
  return () => {
    if (open.delete(token)) emit();
  };
}

export function anyOverlayOpen(): boolean {
  return open.size > 0;
}

export function useAnyOverlayOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    anyOverlayOpen,
    () => false,
  );
}

/** Keeps the window marked as open while `active` is true. */
export function useOverlayPresence(active: boolean) {
  useEffect(() => (active ? markOverlayOpen() : undefined), [active]);
}

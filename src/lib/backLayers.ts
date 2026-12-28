// src/lib/backLayers.ts: Android's "back" closes the topmost open layer (menu, sheet, dialog) before navigating.
// Without this, going back with a menu open closed the menu AND left the screen. LIFO stack: the last opened layer
// is the first to close.

const layers: Array<() => void> = [];

/** Registers an open layer; returns the function that removes it on close/unmount. */
export function pushBackLayer(close: () => void): () => void {
  const entry = () => close();
  layers.push(entry);
  return () => {
    const index = layers.lastIndexOf(entry);
    if (index >= 0) layers.splice(index, 1);
  };
}

/** Closes the top layer; `false` when there was none (then back navigates). */
export function closeTopBackLayer(): boolean {
  const top = layers.pop();
  if (!top) return false;
  top();
  return true;
}

// src/lib/useModalA11y.ts: accessible modal dialog semantics (E18/T8): Esc closes · focus trapped inside
// (Tab/Shift+Tab wrap around) · focus enters the dialog on open · focus RETURNS to the trigger on close. Apply the
// returned ref to the dialog element (which must have role="dialog" aria-modal="true" and tabindex={-1} as the
// focus anchor).
//
// `phase` re-runs the initial focus when the dialog CONTENT changes without unmounting (e.g. EventDialog turns into
// the "deleted, undo" bar): pass a value that changes per phase.

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { pushBackLayer } from "./backLayers";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// Stacked dialogs (e.g. feedback opened from inside the Assistant): only the top one responds to Tab/Esc. Without
// this the bottom one pulled focus back to itself and Esc closed both.
const stack: { current: HTMLElement | null }[] = [];
const top = () => [...stack].reverse().find((layer) => layer.current?.isConnected);

export function useModalA11y<T extends HTMLElement>(onClose: () => void, phase?: unknown, open = true) {
  const ref = useRef<T>(null);
  // onClose is usually inline: kept in a ref so the layer below does not leave and return to the top of the stack
  // on every render.
  const close = useRef(onClose);
  close.current = onClose;

  // trigger captured DURING RENDER (before commit): otherwise the autoFocus of a dialog field steals focus before
  // the effect runs and "return to trigger" aims at the already unmounted field.
  const captured = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  if (open && !captured.current) {
    captured.current = true;
    trigger.current = document.activeElement as HTMLElement | null;
  }

  const focusables = useCallback((): HTMLElement[] => {
    const node = ref.current;
    if (!node) return [];
    return Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement,
    );
  }, []);

  // returns focus to the trigger on close (unmounting or toggling a layer that stays mounted)
  useEffect(() => {
    if (!open) {
      captured.current = false;
      return;
    }
    return () => {
      const el = trigger.current;
      if (el && document.contains(el) && typeof el.focus === "function") el.focus();
      // StrictMode also runs cleanup on mount: only `open=false` releases the capture. Clearing it here swaps the
      // trigger for an internal control on the dialog's next render.
    };
  }, [open]);

  // focus enters the dialog: re-runs when the phase changes (an internal autofocus already contained is respected)
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (!node.contains(document.activeElement)) {
      const list = focusables();
      (list[0] ?? node).focus();
    }
  }, [open, phase, focusables]);

  // Esc closes + focus trapped; reads ref.current LIVE to survive the phase change
  useEffect(() => {
    if (!open) return;
    const layer = ref;
    stack.push(layer);
    const onKey = (e: KeyboardEvent) => {
      const node = ref.current;
      if (!node || top() !== layer) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const list = focusables();
      if (list.length === 0) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const active = document.activeElement as HTMLElement;
      if (e.shiftKey && (active === first || !node.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !node.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    const releaseBack = pushBackLayer(() => close.current());
    return () => {
      releaseBack();
      document.removeEventListener("keydown", onKey, true);
      stack.splice(stack.indexOf(layer), 1);
    };
  }, [open, focusables]);

  return ref;
}

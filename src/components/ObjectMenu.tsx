// src/components/ObjectMenu.tsx: the per-object "⋯" menu, the SINGLE management grammar of the app (product
// decision 2026-07-25, replacing the Edit mode, which had become two different languages under the same button and
// left holes: renaming a source existed nowhere, a loose source could not be deleted). Modeled on the Notebook's ⋯
// (NodeRow), the most mature pattern in the app: an ALWAYS visible trigger (never hover-only, a CONTRIBUTING.md
// rule), a small panel with direct actions, inline rename, two-tap delete via ConfirmDelete.
//
// `children` may be a node or a function (close) => node; actions that should close the panel call close() after
// firing the mutation.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { pushBackLayer } from "@/lib/backLayers";
import "./ObjectMenu.css";

export function ObjectMenu({
  ariaLabel,
  renameValue,
  onRename,
  children,
}: {
  /** what this menu manages (e.g. "Options · Health"): screen reader and title */
  ariaLabel: string;
  /** current name value; together with onRename it enables the "Rename" row (inline input) */
  renameValue?: string;
  onRename?: (next: string) => void;
  children?: ReactNode | ((close: () => void) => ReactNode);
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [availableHeight, setAvailableHeight] = useState<number>();
  const [constrainHeight, setConstrainHeight] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({ visibility: "hidden" });

  const close = () => {
    setOpen(false);
    setRenaming(false);
  };

  // "outside closes": listens to `click` (not `mousedown`). `mousedown` fires BEFORE the target's own `click`: a
  // native listener on `document` in that phase ran in a window where the click about to confirm (Delete/Cancel)
  // had not yet gone through React's dispatch, and the outside click closed the menu first, swallowing the click
  // (real bug: delete closed the panel without deleting). A bubbling `click` only reaches `document` AFTER the
  // target itself (and its React onClick) has run, so a legitimate action always wins over any closing.
  //
  // A tap outside only closes: it is swallowed in the capture phase, before reaching what was underneath. Without
  // this, closing the menu by tapping beside it opened the neighboring Area. Clicks INSIDE the menu follow the
  // behavior above.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current && !rootRef.current.contains(target) && !panelRef.current?.contains(target)) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("click", onDown, true);
    document.addEventListener("keydown", onKey);
    // The Android back button closes only the menu.
    const releaseBack = pushBackLayer(close);
    return () => {
      releaseBack();
      document.removeEventListener("click", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // On the last card there is no screen below for the popover to occupy. Opening upward keeps the document still
  // (without creating a scroll strip the person would have to chase).
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = rootRef.current?.querySelector<HTMLElement>(".eut-omenu-btn");
      const panel = panelRef.current;
      if (!trigger || !panel) return;
      const rect = trigger.getBoundingClientRect();
      // on mobile the tab bar covers the bottom: the menu does not count on that space
      const nav = document.querySelector<HTMLElement>(".eut-bottomnav")?.getBoundingClientRect().height ?? 0;
      const below = Math.max(0, window.innerHeight - nav - rect.bottom - 8);
      const above = Math.max(0, rect.top - 8);
      const contentHeight = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;
      const placeAbove = below < contentHeight && above > below;
      const available = Math.max(44, placeAbove ? above : below);
      // aligned to the right of the "⋯"; if it does not fit up to the left edge, it snaps to it
      const horizontal: CSSProperties =
        rect.right - panel.offsetWidth < 8 ? { left: 8 } : { right: Math.max(8, window.innerWidth - rect.right) };
      setPosition(
        placeAbove
          ? { ...horizontal, bottom: window.innerHeight - rect.top + 4 }
          : { ...horizontal, top: rect.bottom + 4 },
      );
      setAvailableHeight(available);
      setConstrainHeight(contentHeight > available);
    };
    const frame = requestAnimationFrame(place);
    const observer = new ResizeObserver(place);
    if (panelRef.current) observer.observe(panelRef.current);
    window.addEventListener("resize", place);
    // the panel lives in body: scrolling the screen would leave it loose, far from the "⋯"
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", close, { capture: true });
    };
  }, [open]);

  const commitRename = () => {
    const next = draft.trim();
    if (next && next !== renameValue && onRename) onRename(next);
    close();
  };

  return (
    <span className="eut-omenu" ref={rootRef}>
      <button
        type="button"
        className="eut-omenu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={ariaLabel}
        onClick={(e) => {
          // the trigger usually sits OVER a card link: opening the menu never navigates
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
          setRenaming(false);
        }}
      >
        ⋯
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="eut-omenu-panel"
            style={
              {
                ...position,
                "--object-menu-max-height": availableHeight === undefined ? undefined : `${availableHeight}px`,
                "--object-menu-overflow": constrainHeight ? "auto" : "visible",
              } as CSSProperties
            }
            role="menu"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {renaming ? (
              <input
                autoFocus
                className="eut-omenu-input"
                value={draft}
                aria-label={t("source.renameItem")}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setRenaming(false);
                  }
                }}
              />
            ) : (
              <>
                {onRename && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      setDraft(renameValue ?? "");
                      setRenaming(true);
                    }}
                  >
                    {t("source.renameItem")}
                  </button>
                )}
                {typeof children === "function" ? children(close) : children}
              </>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}

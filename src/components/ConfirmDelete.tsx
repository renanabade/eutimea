// src/components/ConfirmDelete.tsx: inline TWO-TAP confirmation for destruction (CONTRIBUTING.md: native
// `confirm()` is forbidden; every deletion asks for inline confirmation, following the Tasks trash pattern). A ✕
// that, when tapped, turns into "Delete / Cancel" right there. It disarms itself and on outside clicks: it never
// stays "armed" waiting for a stray click.
//
// The wrapper is `display:contents` by default (it vanishes from the layout tree): the ✕ inherits the site's
// class/position (`triggerClassName`), so rows with hover-reveal and targets ≥44px still work. Sites with their own
// positioning (e.g. a card's absolute ✕) pass `wrapClassName` and re-anchor in CSS.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./ConfirmDelete.css";

export function ConfirmDelete({
  onConfirm,
  label,
  question,
  confirmLabel,
  altLabel,
  onAlt,
  triggerClassName,
  triggerLabel,
  wrapClassName,
  tone = "danger",
}: {
  onConfirm: () => void;
  /**
   * Second way out, for when "delete" has MORE THAN ONE honest destination for what was inside (e.g. delete the
   * section releasing its tasks, or taking them along). Without this the app decides on its own for the person,
   * which is how the request for "a pop-up asking" was born.
   */
  altLabel?: string;
  onAlt?: () => void;
  /** aria-label/title of the ✕ trigger (what the action deletes) */
  label: string;
  /** short question shown when armed (default: common.deleteConfirm) */
  question?: string;
  /** label of the button that confirms the danger (default: common.delete) */
  confirmLabel?: string;
  /** class of the ✕: inherits position/hover/touch target from the site */
  triggerClassName?: string;
  /** trigger TEXT in place of the ✕ (e.g. "Delete account…": a calm trigger, not a punitive icon) */
  triggerLabel?: string;
  /** wrapper class: only where the ✕ had its own positioning (e.g. absolute) */
  wrapClassName?: string;
  /** "neutral" for significant but NOT destructive actions (adopt a routine, sign out): no red */
  tone?: "danger" | "neutral";
}) {
  const { t } = useTranslation();
  const [armed, setArmed] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  // Auto-disarms by TIME only (5s): never stays "armed" forever waiting for a stray click. There is no "click
  // outside" listener here anymore: it competed with the click on Delete/Cancel (mousedown OR click on a document
  // listener runs in a window where React sometimes had not yet processed the button's own click, and the outside
  // click disarmed first: the click on "Delete" was swallowed, deleting nothing). When ConfirmDelete lives inside
  // an ObjectMenu, the SHELL's outside click (closing the whole panel) already covers "I clicked outside": clicking
  // outside closes everything, including this armed component.
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 5000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <span className={`eut-cd${wrapClassName ? " " + wrapClassName : ""}`} ref={ref}>
      {armed ? (
        <span className="eut-cd-confirm">
          <span className="eut-cd-q">{question ?? t("common.deleteConfirm")}</span>
          <button
            type="button"
            className={`eut-cd-yes${tone === "neutral" ? "" : " danger"}`}
            onClick={() => {
              setArmed(false);
              onConfirm();
            }}
          >
            {confirmLabel ?? t("common.delete")}
          </button>
          {altLabel && onAlt && (
            <button
              type="button"
              className="eut-cd-yes"
              onClick={() => {
                setArmed(false);
                onAlt();
              }}
            >
              {altLabel}
            </button>
          )}
          <button type="button" className="eut-cd-no" onClick={() => setArmed(false)}>
            {t("common.cancel")}
          </button>
        </span>
      ) : (
        <button
          type="button"
          className={`${triggerLabel ? "eut-cd-text" : "eut-cd-x"}${triggerClassName ? " " + triggerClassName : ""}`}
          aria-label={label}
          title={label}
          onClick={() => setArmed(true)}
        >
          {triggerLabel ?? "✕"}
        </button>
      )}
    </span>
  );
}

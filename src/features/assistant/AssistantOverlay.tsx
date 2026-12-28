// AssistantOverlay: the Assistant's frame as a LAYER over the app (mounted once in RootLayout). Desktop/tablet:
// floating window anchored in the corner, the app stays visible behind. Mobile: its own full screen, respecting
// safe area and keyboard. The conversation itself is AssistantPanel, identical in both. Closing (×, Esc, outside
// click) returns the person exactly where they were.

import { useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/lib/useModalA11y";
import { useUIStore } from "@/lib/store";
import { BrandMark } from "@/components/BrandMark";
import { AssistantSurface } from "./AssistantSurface";
import "./assistant.css";
import styles from "./assistantOverlay.module.css";

export function AssistantOverlay() {
  const { t } = useTranslation();
  const open = useUIStore((s) => s.assistantOpen);
  const checkoutOpen = useUIStore((s) => s.assistantCheckoutOpen);
  const close = useUIStore((s) => s.closeAssistant);
  const navigate = useNavigate();
  // On mobile the panel would already take the whole screen: open the Assistant page, which has its own layout for
  // that width. Whoever opened it to subscribe goes on to checkout (store).
  const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 600px)").matches;
  const asPage = open && phone;
  useLayoutEffect(() => {
    if (!asPage) return;
    useUIStore.setState({ assistantOpen: false });
    void navigate({ to: "/assistant" });
  }, [asPage, navigate]);
  const ref = useModalA11y<HTMLDivElement>(close, open && !asPage, open && !asPage);

  useEffect(() => {
    if (!open) return;
    document.documentElement.classList.add("ast-open");
    return () => document.documentElement.classList.remove("ast-open");
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !ref.current || ref.current.contains(document.activeElement)) return;
    const first = ref.current.querySelector<HTMLElement>(
      'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
    );
    (first ?? ref.current).focus();
  }, [open, ref]);

  // Mobile browsers can resize only the visual viewport when the keyboard opens.
  // Follow that visible area while preserving native pinch zoom.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const overlay = ref.current?.parentElement;
    if (!open || !viewport || !overlay) return;
    const resize = () => {
      if (window.matchMedia("(max-width: 600px)").matches && viewport.scale === 1) {
        overlay.style.setProperty("--assistant-viewport-height", `${viewport.height}px`);
        overlay.style.setProperty("--assistant-viewport-top", `${viewport.offsetTop}px`);
      } else {
        overlay.style.removeProperty("--assistant-viewport-height");
        overlay.style.removeProperty("--assistant-viewport-top");
      }
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    window.addEventListener("resize", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      window.removeEventListener("resize", resize);
    };
  }, [open, ref]);

  if (!open || asPage) return null;

  return createPortal(
    <div className={`${styles.overlay} ast-overlay`}>
      <button type="button" className="ast-scrim" tabIndex={-1} aria-hidden="true" onClick={close} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={t(checkoutOpen ? "settings.plan.paidName" : "assistant.title")}
        tabIndex={-1}
        className="ast-window"
      >
        <header className="ast-head">
          <span className="ast-head-id">
            <BrandMark className="ast-brand-mark" />
            <span>{t(checkoutOpen ? "settings.plan.paidName" : "assistant.name")}</span>
          </span>
          <button type="button" className="ast-close" onClick={close} aria-label={t("assistant.close")}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </header>
        <div className="ast-body">
          <AssistantSurface />
        </div>
      </div>
    </div>,
    document.body,
  );
}

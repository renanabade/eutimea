// src/features/settings/ThemePreview.tsx: SEE THE THEME BEFORE SUBSCRIBING.
//
// A theme is not chosen by three color dots. Whoever pays for Sapphire needs to see Sapphire, and the old
// alternative (apply and see) is exactly what cannot happen with a locked theme.
//
// HOW THIS WORKS, and why it cost almost nothing: the selectors in tokens.css are
// `[data-theme="x"][data-mode="y"]`, NOT `:root[data-theme=...]`. So any element with those two attributes inherits
// the theme's whole palette: accent, tones, cats, atmosphere, radius. The preview is a real piece of the app inside
// a <div>, with the same tokens the real screen would use. No static screenshot: a capture ages silently and starts
// lying about the product, which is exactly the defect the landing has today.
//
// The preview does NOT change the account's theme, writes no claim and saves no preference. It only draws.

import { BrandMark } from "@/components/BrandMark";
import { createPortal } from "react-dom";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ColorMode } from "@shared/types";
import { resolveMode, THEME_CREDITS, type ThemeId } from "@/theme/applyTheme";
import { useModalA11y } from "@/lib/useModalA11y";
import styles from "./theme-preview.module.css";

export function ThemePreview({
  theme,
  mode,
  claimed,
  onClose,
  onSubscribe,
  note,
  checkoutError = false,
}: {
  theme: string;
  mode: ColorMode;
  /** acquired right: the person CAN already use it, so the preview asks for nothing, it just shows. */
  claimed: boolean;
  onClose: () => void;
  /**
   * WITHOUT this function the preview sells nothing: it just shows the theme and closes. That is how onboarding
   * uses it: there Premium has its own moment, and sending the person to checkout in the middle of choosing a theme
   * wrecked the presentation that comes after (complaint from 2026-09-04).
   */
  onSubscribe?: () => void;
  /** replaces the footer note when the caller has something more accurate to say there. */
  note?: string;
  checkoutError?: boolean;
}) {
  const { t } = useTranslation();
  const ref = useModalA11y<HTMLDivElement>(onClose);
  const [resolvido, setPreviewMode] = useState(() => resolveMode(mode));
  const credit = THEME_CREDITS[theme as ThemeId];
  const nome = t(`settings.theme.${theme}`);

  return createPortal(
    <div
      className={`${styles.page} eut-tprev-back`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="eut-tprev" role="dialog" aria-modal="true" aria-label={nome} tabIndex={-1} ref={ref}>
        <header className="eut-tprev-head">
          <div>
            <span className="eut-tprev-kicker">
              {claimed ? t("settings.theme.preview.kickerYours") : t("settings.theme.preview.kicker")}
            </span>
            <h3 className="eut-tprev-title">{nome}</h3>
          </div>
          <button type="button" className="eut-tprev-close" onClick={onClose} aria-label={t("common.close")}>
            ×
          </button>
        </header>

        {/* The REAL CLIPPING. The two data-* attributes make the whole theme palette flow down from here. */}
        <div className={styles.modes} role="group" aria-label={t("settings.mode")}>
          {(["light", "dark"] as const).map((m) => (
            <button type="button" key={m} aria-pressed={resolvido === m} onClick={() => setPreviewMode(m)}>
              {t(`settings.mode.${m}`)}
            </button>
          ))}
        </div>
        <div className="eut-tprev-stage">
          <div className="eut-tprev-shot" data-theme={theme} data-mode={resolvido}>
            <div className="eut-tprev-atmo" aria-hidden="true" />
            <div className="eut-tprev-inner" aria-hidden="true">
              <div className="eut-tprev-nav">
                <span className="eut-tprev-brand">
                  <BrandMark />
                  <span>{t("app.wordmark")}</span>
                </span>
                <span className="eut-tprev-links">
                  <b>{t("nav.today")}</b>
                  <span>{t("nav.calendar")}</span>
                  <span>{t("nav.areas")}</span>
                </span>
              </div>
              <div className="eut-tprev-body">
                <span className="eut-tprev-date">{t("settings.theme.preview.day")}</span>
                <div className="eut-tprev-hero">{t("today.moment.tarde")}</div>
                <div className="eut-tprev-rhythm">
                  {(["manha", "tarde", "noite"] as const).map((m, i) => (
                    <div key={m} className="eut-tprev-col" data-current={i === 1 ? "1" : "0"}>
                      <span className="eut-tprev-label">{t(`today.period.${m}`)}</span>
                      <span className="eut-tprev-line" />
                      <span className="eut-tprev-line is-short" />
                    </div>
                  ))}
                </div>
                <div className="eut-tprev-cards">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="eut-tprev-card" style={{ ["--c" as string]: `var(--cat-${n})` }}>
                      <span className="eut-tprev-line is-tiny" />
                      <span className="eut-tprev-line" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {credit && (
          <p className={styles.credit}>
            {t("settings.theme.inspiredBy")}{" "}
            <a href={credit.url} target="_blank" rel="noreferrer">
              {credit.name}
            </a>{" "}
            ·{" "}
            <a href={credit.license} target="_blank" rel="noreferrer">
              MIT
            </a>
          </p>
        )}

        <footer className="eut-tprev-foot">
          <p className="eut-tprev-note">
            {claimed ? t("settings.theme.preview.yoursNote") : (note ?? t("settings.theme.preview.note"))}
          </p>
          <div className="eut-tprev-actions">
            <button type="button" className="eut-tprev-back-btn" onClick={onClose}>
              {t("settings.theme.preview.back")}
            </button>
            {!claimed && onSubscribe && (
              <button type="button" className="eut-tprev-cta" onClick={onSubscribe}>
                {t("settings.theme.preview.cta")}
              </button>
            )}
          </div>
          {checkoutError ? (
            <p className="assistant-checkout-error" role="alert">
              {t("assistant.checkout.error")}
            </p>
          ) : null}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

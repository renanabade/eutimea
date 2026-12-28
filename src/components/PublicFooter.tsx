// src/components/PublicFooter.tsx: footer of the PUBLIC screens (landing, welcome, legal pages). It used to have
// only the wordmark: no legal link anywhere in the signed-out flow (LGPD risk). Now it leads to /privacy, /terms
// and a support contact, and brings the LANGUAGE SELECTOR (native name, compact menu). Tokens only.

import { useTranslation } from "react-i18next";
import type { Locale } from "@shared/types";
import { useUIStore } from "@/lib/store";
import { Select } from "./Select";
import { LocaleStatus, LOCALE_NAMES } from "./LocaleStatus";
import "./PublicFooter.css";

// Placeholder: REPLACE with the real support email before the public launch.
export { SUPPORT_EMAIL } from "@shared/legal";

// Languages with NATIVE NAMES (each language recognizes itself by its own name, never translated). Shown in a
// compact MENU (LangSelect), not a row of pills: 6 names side by side would be huge.
export const LANGS: { value: Locale; label: string }[] = (Object.keys(LOCALE_NAMES) as Locale[]).map((value) => ({
  value,
  label: LOCALE_NAMES[value],
}));

/**
 * Compact language selector (native menu): public footer AND corner of the landing. The app already detects the
 * language by itself (navigator.language → 6, otherwise English); this is only the safety net to switch by hand
 * without scrolling to the footer.
 */
// globe = "this is language" (the native name alone does not tell that to someone who does not recognize their own
// language).
const GLOBE = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18" />
    <ellipse cx="12" cy="12" rx="4" ry="9" />
  </svg>
);

export function LangSelect({ className }: { className?: string }) {
  const { t } = useTranslation();
  const locale = useUIStore((s) => s.locale);
  const setLocale = useUIStore((s) => s.setLocale);
  return (
    <Select
      className={`eut-langselect${className ? ` ${className}` : ""}`}
      ariaLabel={t("footer.language")}
      value={locale}
      options={LANGS}
      // The value is the APPLIED language: if the catalog fails, choosing the same language again already retries
      // (the loading/failure state appears in the footer's LocaleStatus).
      onChange={(v) => {
        void setLocale(v as Locale);
      }}
      leadingIcon={GLOBE}
    />
  );
}

// Brand Instagram (@eutimea), the only social network. Glyph in the same thin stroke as GLOBE.
export const INSTAGRAM_URL = "https://instagram.com/eutimea";
export const INSTAGRAM = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
    <circle cx="12" cy="12" r="4" />
    <circle cx="17.2" cy="6.8" r="0.9" fill="currentColor" stroke="none" />
  </svg>
);

export function PublicFooter() {
  const { t } = useTranslation();
  return (
    <footer className="eut-pubfoot">
      <LangSelect />
      <LocaleStatus floating />
      <nav className="eut-pubfoot-links" aria-label={t("footer.aria")}>
        {/* mobile app (/app): someone who scrolled the whole page looking for "is there an app?" finds it here */}
        <a href="/app">{t("footer.app")}</a>
        <a href="/privacy">{t("footer.privacy")}</a>
        <a href="/terms">{t("footer.terms")}</a>
        <a href="/changelog">{t("footer.changelog")}</a>
        <a href="/support">{t("footer.support")}</a>
        <a
          className="eut-pubfoot-ig"
          href={INSTAGRAM_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Instagram · @eutimea"
          title="@eutimea"
        >
          {INSTAGRAM}
        </a>
      </nav>
      <span className="eut-pubfoot-mark">eutimea</span>
    </footer>
  );
}

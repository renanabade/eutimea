// src/components/LocaleStatus.tsx: state of the language request (#178). The selector always shows the APPLIED
// language; here it discreetly shows what is still loading and, if the catalog did not arrive, the notice with "Try
// again" for the same language, without going through another.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Locale } from "@shared/types";
import { useUIStore } from "@/lib/store";
import "./LocaleStatus.css";

export const LOCALE_NAMES: Readonly<Record<Locale, string>> = {
  pt: "Português",
  en: "English",
  es: "Español",
  fr: "Français",
  it: "Italiano",
  de: "Deutsch",
};

/** Delay before showing "loading": a cached catalog switches without flashing a notice. */
const PENDING_DELAY_MS = 300;

export function LocaleStatus({
  onRetry,
  floating,
}: {
  /** Callers with an effect beyond the device (Settings saves to the account) pass their own retry. */
  onRetry?: (locale: Locale) => void;
  /** Public footer: notice fixed at the bottom of the screen, visible from any selector on the page. */
  floating?: boolean;
}) {
  const { t } = useTranslation();
  const pending = useUIStore((s) => s.pendingLocale);
  const failed = useUIStore((s) => s.localeError);
  const [showPending, setShowPending] = useState(false);

  useEffect(() => {
    setShowPending(false);
    if (!pending) return;
    const timer = window.setTimeout(() => setShowPending(true), PENDING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  const className = `eut-locale-status${floating ? " eut-locale-status--floating" : ""}`;
  if (failed) {
    const retry = () => {
      if (onRetry) onRetry(failed);
      else void useUIStore.getState().retryLocale();
    };
    return (
      <div className={className} role="alert" data-state="error">
        <span className="eut-locale-status-text">{t("locale.failed", { language: LOCALE_NAMES[failed] })}</span>
        <span className="eut-locale-status-actions">
          <button type="button" className="eut-locale-status-btn" onClick={retry}>
            {t("common.retry")}
          </button>
          {floating && (
            <button
              type="button"
              className="eut-locale-status-btn eut-locale-status-close"
              aria-label={t("common.close")}
              onClick={() => useUIStore.getState().dismissLocaleError()}
            >
              ×
            </button>
          )}
        </span>
      </div>
    );
  }
  // The live region always exists, so the screen reader announces the text when it enters.
  return (
    <div className={className} role="status" data-state={pending && showPending ? "loading" : "idle"}>
      {pending && showPending ? (
        <span className="eut-locale-status-text">{t("locale.loading", { language: LOCALE_NAMES[pending] })}</span>
      ) : null}
    </div>
  );
}

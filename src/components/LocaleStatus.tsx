// src/components/LocaleStatus.tsx — estado do pedido de idioma (#178). O seletor mostra sempre o
// idioma APLICADO; aqui aparece, discreto, o que ainda está carregando e, se o catálogo não
// chegou, o aviso com "Tentar novamente" para o mesmo idioma, sem passar por outro.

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

/** Atraso antes de mostrar "carregando": catálogo em cache troca sem piscar aviso. */
const PENDING_DELAY_MS = 300;

export function LocaleStatus({
  onRetry,
  floating,
}: {
  /** Quem tem efeito além do aparelho (Ajustes salva na conta) passa a própria nova tentativa. */
  onRetry?: (locale: Locale) => void;
  /** Rodapé público: aviso fixo na base da tela, visível de qualquer seletor da página. */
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
  // A região viva existe sempre, para o leitor de tela anunciar quando o texto entrar.
  return (
    <div className={className} role="status" data-state={pending && showPending ? "loading" : "idle"}>
      {pending && showPending ? (
        <span className="eut-locale-status-text">{t("locale.loading", { language: LOCALE_NAMES[pending] })}</span>
      ) : null}
    </div>
  );
}

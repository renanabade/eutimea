// src/components/PublicFooter.tsx — rodapé das telas PÚBLICAS (landing, welcome, páginas legais).
// Antes só tinha a wordmark: nenhum link legal em lugar nenhum do fluxo deslogado (auditoria #8,
// risco LGPD). Agora leva a /privacy, /terms e a um contato de suporte — e traz o SELETOR
// DE IDIOMA (nome nativo, menu compacto). Só tokens.

import { useTranslation } from "react-i18next";
import type { Locale } from "@shared/types";
import { useUIStore } from "@/lib/store";
import { Select } from "./Select";
import { LocaleStatus, LOCALE_NAMES } from "./LocaleStatus";
import "./PublicFooter.css";

// Placeholder — TROCAR pelo e-mail de suporte real antes do lançamento público.
export { SUPPORT_EMAIL } from "@shared/legal";

// Idiomas com NOME NATIVO (cada língua se reconhece no próprio nome — nunca traduzido). Exibidos
// num MENU compacto (LangSelect), não numa fileira de pílulas: 6 nomes lado a lado ficariam enormes.
export const LANGS: { value: Locale; label: string }[] = (Object.keys(LOCALE_NAMES) as Locale[]).map((value) => ({
  value,
  label: LOCALE_NAMES[value],
}));

/** Seletor de idioma compacto (menu nativo) — rodapé público E canto da landing. O app já detecta
 *  o idioma sozinho (navigator.language → 6, senão inglês); isto é só a rede de segurança pra
 *  trocar na mão sem rolar até o rodapé. */
// globo = "isto é idioma" (o nome nativo sozinho não diz isso a quem não reconhece a própria língua).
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
      // O valor é o idioma APLICADO: se o catálogo falhar, escolher o mesmo idioma de novo já tenta
      // outra vez (o estado de carregando/falha aparece no LocaleStatus do rodapé).
      onChange={(v) => {
        void setLocale(v as Locale);
      }}
      leadingIcon={GLOBE}
    />
  );
}

// Instagram da marca (@eutimea) — o único social. Glifo no mesmo traço fino do GLOBE.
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
        {/* app de celular (/app): quem rolou a página inteira procurando "tem app?" acha aqui */}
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

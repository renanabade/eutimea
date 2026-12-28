// src/features/legal/LegalPage.tsx — páginas públicas /privacy e /terms.
// Deslogado E logado caem aqui pelo AuthGate (mesmo padrão do /reset-password): o router só monta
// com sessão, então navegação aqui é <a href> (window), nunca TanStack Router. Só tokens de
// tokens.css. Copy honesta ×6 idiomas, FIEL ao estado real do produto (GDPR+LGPD).
//
// RASCUNHO JURÍDICO — descreve com honestidade o que o app faz hoje, mas PRECISA de revisão de um
// advogado antes do lançamento. Nada aqui promete o que o código não cumpre: o conteúdo passa a
// ser cifrado no SERVIDOR antes de gravar (docs/ENCRYPTION.md, regime 'server') — isto NÃO é
// criptografia ponta a ponta nem "zero-knowledge" (a chave mora no Worker, não só com quem
// escreveu), e privacy.storage é deliberadamente honesto sobre esse limite, nunca promete mais.
// ESTE TEXTO SÓ PODE IR AO AR DEPOIS do passo 12 do cutover (docs/ENCRYPTION.md, "ponto de não
// retorno") — antes disso a cifra existe no código mas ainda não está ligada, e a frase seria
// falsa. Se mudar de novo, reconferir EFFECTIVE_DATE abaixo contra o dia real do deploy.

import { useTranslation } from "react-i18next";
import { PublicFooter } from "@/components/PublicFooter";
import {
  PRIVACY_EFFECTIVE_DATE as PRIVACY_DATE,
  PRIVACY_SECTIONS,
  SUPPORT_EMAIL,
  TERMS_EFFECTIVE_DATE as TERMS_DATE,
  TERMS_SECTIONS,
  effectiveDate,
  type LegalSection,
} from "@shared/legal";
import { isNativeApp } from "@/lib/native";
import "./legal.css";

// Datas efetivas e seções em shared/legal.ts: o Worker pré-renderiza o mesmo esboço em pt.
const PRIVACY_EFFECTIVE_DATE = effectiveDate(PRIVACY_DATE);
const TERMS_EFFECTIVE_DATE = effectiveDate(TERMS_DATE);

/** A moldura das públicas (herói + corpo + rodapé). Exportada porque a página de Novidades usa a
 *  MESMA — ela é irmã de /privacy e /terms: pública, fora do router, indexável. */
export function LegalShell({
  title,
  lede,
  updated,
  children,
}: {
  title: string;
  lede: string;
  /** linha "atualizado em ..." — só as legais têm data efetiva; /app não tem (é uma página de
   *  estado, não um documento), e uma data ali só envelheceria sozinha na tela. */
  updated?: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  // "legal.back" já vem como "← Palavra" em todo idioma (conferido nos 6 common.json);
  // separamos a seta do rótulo aqui pra ganhar o mesmo padrão seta+rótulo do resto do
  // app (.src-back) sem precisar de chave i18n nova.
  const backLabel = t("legal.back").replace(/^\s*←\s*/, "");
  // No app, "/" já é o login nativo ou o Hoje (nunca a landing); voltar pela história devolve
  // a pessoa à tela de onde abriu o termo (paywall, login), sem perder o lugar. Vale também para
  // quem chegou de outra tela do site, como o /native-auth dos apps 1.0.0/1.0.1 (#89 E3): a
  // landing tem preço e tiraria a pessoa do fluxo de cadastro.
  const backInApp = (event: React.MouseEvent<HTMLAnchorElement>) => {
    const fromSite = (() => {
      try {
        return new URL(document.referrer).origin === window.location.origin;
      } catch {
        return false;
      }
    })();
    if (!(isNativeApp() || fromSite) || window.history.length < 2) return;
    event.preventDefault();
    window.history.back();
  };
  return (
    <main className="eut-legal">
      <div className="eut-atmo" aria-hidden="true" style={{ backgroundImage: "var(--atmosphere)" }} />

      <header className="lg-hero">
        <a className="lg-back" href="/" onClick={backInApp}>
          <span className="lg-back-arrow" aria-hidden="true">
            ←
          </span>
          {backLabel}
        </a>
        <p className="lg-wordmark">eutimea</p>
        <h1 className="lg-title">{title}</h1>
        <p className="lg-lede">{lede}</p>
        {updated ? <p className="lg-updated">{updated}</p> : null}
      </header>

      <article className="lg-body">{children}</article>

      <PublicFooter />
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="lg-sec">
      <h2 className="lg-sec-title">{title}</h2>
      {children}
    </section>
  );
}

/** Data efetiva formatada no idioma ativo com Intl. */
function useUpdatedLine(key: string, effectiveDate: Date) {
  const { t, i18n } = useTranslation();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "long" }).format(effectiveDate);
  return t(key, { date });
}

/** Uma seção "título + parágrafo" a partir de um prefixo de chave (`.title` / `.text`). */
function P({ k }: { k: string }) {
  const { t } = useTranslation();
  return (
    <Section title={t(`${k}.title`)}>
      <p className="lg-p">{t(`${k}.text`)}</p>
    </Section>
  );
}

function Sections({ sections }: { sections: readonly LegalSection[] }) {
  const { t } = useTranslation();
  return (
    <>
      {sections.map(({ key, list }) =>
        list ? (
          <Section key={key} title={t(`${key}.title`)}>
            <ul className="lg-list">
              {Array.from({ length: list }, (_, i) => (
                <li key={i}>{t(`${key}.${i + 1}`)}</li>
              ))}
            </ul>
          </Section>
        ) : (
          <P key={key} k={key} />
        ),
      )}
    </>
  );
}

export function PrivacyPage() {
  const { t } = useTranslation();
  return (
    <LegalShell
      title={t("privacy.title")}
      lede={t("privacy.lede")}
      updated={useUpdatedLine("privacy.updated", PRIVACY_EFFECTIVE_DATE)}
    >
      <Sections sections={PRIVACY_SECTIONS} />
      <Section title={t("privacy.contact.title")}>
        <p className="lg-p">
          {t("privacy.contact.text")}{" "}
          <a className="lg-link" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
        </p>
      </Section>
    </LegalShell>
  );
}

export function TermsPage() {
  const { t } = useTranslation();
  return (
    <LegalShell
      title={t("terms.title")}
      lede={t("terms.lede")}
      updated={useUpdatedLine("terms.updated", TERMS_EFFECTIVE_DATE)}
    >
      <Sections sections={TERMS_SECTIONS} />
      <Section title={t("terms.contact.title")}>
        <p className="lg-p">
          {t("terms.contact.text")}{" "}
          <a className="lg-link" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
        </p>
      </Section>
    </LegalShell>
  );
}

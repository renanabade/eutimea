// src/features/legal/LegalPage.tsx: public pages /privacy and /terms. Logged out AND logged in land here through
// the AuthGate (same pattern as /reset-password): the router only mounts with a session, so navigation here is <a
// href> (window), never TanStack Router. Only tokens from tokens.css. Honest copy ×6 languages, FAITHFUL to the
// real state of the product (GDPR+LGPD).
//
// LEGAL DRAFT: honestly describes what the app does today, but NEEDS review by a lawyer before launch. Nothing here
// promises what the code does not deliver: content is now encrypted on the SERVER before writing
// (docs/ENCRYPTION.md, 'server' regime). This is NOT end-to-end encryption or "zero-knowledge" (the key lives in
// the Worker, not only with whoever wrote), and privacy.storage is deliberately honest about that limit, never
// promising more. THIS TEXT MAY ONLY GO LIVE AFTER step 12 of the cutover (docs/ENCRYPTION.md, "point of no
// return"): before that the encryption exists in code but is not yet on, and the sentence would be false. If it
// changes again, recheck EFFECTIVE_DATE below against the real deploy day.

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

// Effective dates and sections in shared/legal.ts: the Worker pre-renders the same draft in pt.
const PRIVACY_EFFECTIVE_DATE = effectiveDate(PRIVACY_DATE);
const TERMS_EFFECTIVE_DATE = effectiveDate(TERMS_DATE);

/**
 * The frame of the public pages (hero + body + footer). Exported because the Novidades page uses the SAME one: it
 * is a sibling of /privacy and /terms: public, outside the router, indexable.
 */
export function LegalShell({
  title,
  lede,
  updated,
  children,
}: {
  title: string;
  lede: string;
  /**
   * "updated on ..." line: only the legal ones have an effective date; /app does not (it is a status page, not a
   * document), and a date there would only age by itself on screen.
   */
  updated?: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  // "legal.back" already comes as "← Word" in every language (checked in the 6 common.json); we split the arrow
  // from the label here to get the same arrow+label pattern as the rest of the app (.src-back) without needing a
  // new i18n key.
  const backLabel = t("legal.back").replace(/^\s*←\s*/, "");
  // In the app, "/" is already the native login or Today (never the landing); going back through history returns
  // the person to the screen they opened the terms from (paywall, login), without losing their place. Also applies
  // to those coming from another site screen, like the /native-auth of apps 1.0.0/1.0.1 (#89 E3): the landing has
  // pricing and would pull the person out of the sign-up flow.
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

/** Effective date formatted in the active language with Intl. */
function useUpdatedLine(key: string, effectiveDate: Date) {
  const { t, i18n } = useTranslation();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "long" }).format(effectiveDate);
  return t(key, { date });
}

/** A "title + paragraph" section from a key prefix (`.title` / `.text`). */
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

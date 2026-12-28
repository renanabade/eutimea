// shared/legal.ts — o esboço de /privacy e /terms: seções, datas e o e-mail de suporte.
//
// A página React (src/features/legal/LegalPage.tsx) e o pré-render do Worker (texto em pt no HTML
// cru, para o revisor do Play e para quem lê sem JavaScript) montam a partir daqui, então as duas
// nunca divergem. O texto em si vem das chaves `privacy.*` / `terms.*` dos common.json.

/** O único e-mail de suporte do produto: site, páginas legais, /support e security.txt. */
export const SUPPORT_EMAIL = "support@eutimea.com";

/** Datas efetivas. ATUALIZAR quando um texto legal mudar. */
export const PRIVACY_EFFECTIVE_DATE = "2026-12-28";
export const TERMS_EFFECTIVE_DATE = "2026-11-10";

/** Uma seção: prefixo com `.title` + `.text`, ou uma lista (`.title` + `.1`…`.n`). */
export type LegalSection = { key: string; list?: number };

export const PRIVACY_SECTIONS: readonly LegalSection[] = [
  { key: "privacy.controller" },
  { key: "privacy.collect" },
  { key: "privacy.basis" },
  { key: "privacy.notcollect", list: 4 },
  { key: "privacy.thirdparties" },
  { key: "privacy.processors" },
  { key: "privacy.statistics" },
  { key: "privacy.friends" },
  { key: "privacy.googleLimited" },
  { key: "privacy.fonts" },
  { key: "privacy.storage" },
  { key: "privacy.cookies" },
  { key: "privacy.waitlist" },
  { key: "privacy.retention" },
  { key: "privacy.transfer" },
  { key: "privacy.rights" },
  { key: "privacy.children" },
  { key: "privacy.email" },
  { key: "privacy.changes" },
];

export const TERMS_SECTIONS: readonly LegalSection[] = [
  { key: "terms.what" },
  { key: "terms.notmedical" },
  { key: "terms.account" },
  { key: "terms.subscription" },
  { key: "terms.content" },
  { key: "terms.use" },
  { key: "terms.liability" },
  { key: "terms.termination" },
  { key: "terms.law" },
  { key: "terms.changes" },
];

/** Data efetiva como Date local (meio-dia, para não virar o dia anterior em fuso negativo). */
export function effectiveDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 12);
}

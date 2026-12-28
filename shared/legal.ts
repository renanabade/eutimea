// shared/legal.ts: the outline of /privacy and /terms: sections, dates and the support email.
//
// The React page (src/features/legal/LegalPage.tsx) and the Worker pre-render (pt text in the raw
// HTML, for the Play reviewer and for those reading without JavaScript) build from here, so the two
// never diverge. The text itself comes from the `privacy.*` / `terms.*` keys of the common.json files.

/** The product's only support email: site, legal pages, /support and security.txt. */
export const SUPPORT_EMAIL = "support@eutimea.com";

/** Effective dates. UPDATE when a legal text changes. */
export const PRIVACY_EFFECTIVE_DATE = "2026-12-28";
export const TERMS_EFFECTIVE_DATE = "2026-11-10";

/** A section: prefix with `.title` + `.text`, or a list (`.title` + `.1`…`.n`). */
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

/** Effective date as a local Date (noon, so it does not become the previous day in a negative time zone). */
export function effectiveDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 12);
}

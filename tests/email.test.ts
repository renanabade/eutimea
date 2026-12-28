// tests/email.test.ts: CONTRACT of the i18n transactional emails (worker/lib/email.ts).
//
// What is locked here: subject AND body come in the 6 house languages (pt/en/es/fr/it/de), always with the injected
// link and the "— eutimea" signature; an unknown/absent locale falls to ENGLISH, like the front end (src/i18n ·
// fallbackLng: "en"), a product decision of 2026-08-05. No worker/D1: they are pure functions (subject/text), like
// markdown.test.ts.

import { describe, it, expect } from "vitest";
import { resetEmail, verifyEmail, type LocalizedEmail } from "../worker/lib/email";

const LINK = "https://eutimea.app/reset-password?token=abc123";
const LOCALES = ["pt", "en", "es", "fr", "it", "de"] as const;

/** Every house email has a non-empty subject with "eutimea", the link in the body and the signature. */
function assertWellFormed(e: LocalizedEmail) {
  expect(e.subject.trim().length).toBeGreaterThan(0);
  expect(e.subject).toContain("eutimea");
  expect(e.text).toContain(LINK);
  expect(e.text.trimEnd().endsWith("— eutimea")).toBe(true);
}

describe("CONTRACT · password reset email (i18n)", () => {
  it("resolves in the 3 locales: subject, body and link", () => {
    for (const loc of LOCALES) assertWellFormed(resetEmail(LINK, loc));
  });

  it("each language has its own text and subject (not copied pt)", () => {
    const pt = resetEmail(LINK, "pt");
    for (const loc of ["en", "es", "fr", "it", "de"] as const) {
      expect(resetEmail(LINK, loc).text).not.toBe(pt.text);
      expect(resetEmail(LINK, loc).subject).not.toBe(pt.subject);
    }
  });

  it("unknown, empty, absent or null locale → en (fallback)", () => {
    const en = resetEmail(LINK, "en");
    expect(resetEmail(LINK, "ja")).toEqual(en); // unsupported language → English
    expect(resetEmail(LINK, "")).toEqual(en);
    expect(resetEmail(LINK, undefined)).toEqual(en);
    expect(resetEmail(LINK, null)).toEqual(en);
    expect(resetEmail(LINK, "pt")).not.toEqual(en); // Portuguese only when asked
  });
});

describe("CONTRACT · email confirmation email (i18n)", () => {
  it("resolves in the 3 locales: subject, body and link", () => {
    for (const loc of LOCALES) assertWellFormed(verifyEmail(LINK, loc));
  });

  it("each language has its own text and subject (not copied pt)", () => {
    const pt = verifyEmail(LINK, "pt");
    for (const loc of ["en", "es", "fr", "it", "de"] as const) {
      expect(verifyEmail(LINK, loc).text).not.toBe(pt.text);
      expect(verifyEmail(LINK, loc).subject).not.toBe(pt.subject);
    }
  });

  it("unknown or absent locale → en (fallback)", () => {
    const en = verifyEmail(LINK, "en");
    expect(verifyEmail(LINK, "xx")).toEqual(en);
    expect(verifyEmail(LINK, undefined)).toEqual(en);
    expect(verifyEmail(LINK, null)).toEqual(en);
    expect(verifyEmail(LINK, "pt")).not.toEqual(en);
  });
});

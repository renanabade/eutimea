// tests/email.test.ts — CONTRATO dos e-mails transacionais i18n (worker/lib/email.ts).
//
// O que está travado aqui: assunto E corpo saem nos 6 idiomas da casa (pt/en/es/fr/it/de),
// sempre com o link injetado e a assinatura "— eutimea"; locale desconhecido/ausente cai no INGLES,
// igual ao front (src/i18n · fallbackLng: "en") — decisao do autor em 2026-08-05.
// Sem worker/D1: são funções puras (subject/text), como o markdown.test.ts.

import { describe, it, expect } from "vitest";
import { resetEmail, verifyEmail, type LocalizedEmail } from "../worker/lib/email";

const LINK = "https://eutimea.app/reset-password?token=abc123";
const LOCALES = ["pt", "en", "es", "fr", "it", "de"] as const;

/** Todo e-mail da casa tem assunto não-vazio com "eutimea", o link no corpo e a assinatura. */
function assertWellFormed(e: LocalizedEmail) {
  expect(e.subject.trim().length).toBeGreaterThan(0);
  expect(e.subject).toContain("eutimea");
  expect(e.text).toContain(LINK);
  expect(e.text.trimEnd().endsWith("— eutimea")).toBe(true);
}

describe("CONTRATO · e-mail de redefinição de senha (i18n)", () => {
  it("resolve nos 3 locales — assunto, corpo e link", () => {
    for (const loc of LOCALES) assertWellFormed(resetEmail(LINK, loc));
  });

  it("cada idioma tem texto e assunto próprios (não é pt copiado)", () => {
    const pt = resetEmail(LINK, "pt");
    for (const loc of ["en", "es", "fr", "it", "de"] as const) {
      expect(resetEmail(LINK, loc).text).not.toBe(pt.text);
      expect(resetEmail(LINK, loc).subject).not.toBe(pt.subject);
    }
  });

  it("locale desconhecido, vazio, ausente ou nulo → en (fallback)", () => {
    const en = resetEmail(LINK, "en");
    expect(resetEmail(LINK, "ja")).toEqual(en); // idioma não suportado → inglês
    expect(resetEmail(LINK, "")).toEqual(en);
    expect(resetEmail(LINK, undefined)).toEqual(en);
    expect(resetEmail(LINK, null)).toEqual(en);
    expect(resetEmail(LINK, "pt")).not.toEqual(en); // português só quando pedido
  });
});

describe("CONTRATO · e-mail de confirmação de e-mail (i18n)", () => {
  it("resolve nos 3 locales — assunto, corpo e link", () => {
    for (const loc of LOCALES) assertWellFormed(verifyEmail(LINK, loc));
  });

  it("cada idioma tem texto e assunto próprios (não é pt copiado)", () => {
    const pt = verifyEmail(LINK, "pt");
    for (const loc of ["en", "es", "fr", "it", "de"] as const) {
      expect(verifyEmail(LINK, loc).text).not.toBe(pt.text);
      expect(verifyEmail(LINK, loc).subject).not.toBe(pt.subject);
    }
  });

  it("locale desconhecido ou ausente → en (fallback)", () => {
    const en = verifyEmail(LINK, "en");
    expect(verifyEmail(LINK, "xx")).toEqual(en);
    expect(verifyEmail(LINK, undefined)).toEqual(en);
    expect(verifyEmail(LINK, null)).toEqual(en);
    expect(verifyEmail(LINK, "pt")).not.toEqual(en);
  });
});

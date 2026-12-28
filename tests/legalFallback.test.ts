// tests/legalFallback.test.ts: /privacy and /terms have text in the raw HTML, in pt, coming from the same keys as
// the React page (#71 D9).
import { describe, expect, it } from "vitest";
import pt from "../src/i18n/locales/pt/common.json";
import { legalFallback } from "../worker/legalFallback";
import { PRIVACY_SECTIONS, SUPPORT_EMAIL } from "../shared/legal";

const text = pt as Record<string, string>;
const escaped = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

describe("legal text in the raw HTML", () => {
  it("privacy: h1, date, all sections and the support email", () => {
    const html = legalFallback("/privacy")!;
    expect(html).toContain(`<h1>${escaped(text["privacy.title"]!)}</h1>`);
    expect(html).toContain("28 de dezembro de 2026");
    for (const { key } of PRIVACY_SECTIONS) expect(html).toContain(`<h2>${escaped(text[`${key}.title`]!)}</h2>`);
    expect(html).toContain(escaped(text["privacy.storage.text"]!));
    expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
    expect(html).not.toContain("{{");
  });

  it("terms too, and other routes get nothing", () => {
    expect(legalFallback("/terms")).toContain(`<h1>${escaped(text["terms.title"]!)}</h1>`);
    expect(legalFallback("/terms")).toContain("10 de novembro de 2026");
    expect(legalFallback("/changelog")).toBeNull();
  });

  it("/delete-account and /support: body with the text and the support email", () => {
    const del = legalFallback("/delete-account")!;
    expect(del).toContain(`<h1>${escaped(text["deleteAccount.title"]!)}</h1>`);
    expect(del).toContain(escaped(text["deleteAccount.app.text"]!));
    expect(del).toContain(`mailto:${SUPPORT_EMAIL}`);
    const support = legalFallback("/support")!;
    expect(support).toContain(`<h1>${escaped(text["support.title"]!)}</h1>`);
    expect(support).toContain(escaped(text["support.deletion.text"]!));
    expect(support).toContain(`mailto:${SUPPORT_EMAIL}`);
    expect(del + support).not.toContain("{{");
  });
});

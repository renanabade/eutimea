import { describe, expect, it } from "vitest";
import { FOUNDER_END, FOUNDER_FINAL_HOURS, FOUNDER_FORM_GRACE_END, founderState } from "../shared/founder";
import {
  buildStaticPix,
  crc16,
  founderPix,
  founderPixPayload,
  parseEmv,
  pixDetails,
  validFounderBrCode,
} from "../worker/founder/brcode";
import { qrSvg } from "../worker/founder/page";
import qrcode from "qrcode-generator";
import { singleLine } from "../worker/founder/routes";
import {
  bannerAllowedHere,
  founderAudience,
  founderBannerCopy,
  showFounderBanner,
  type BannerContext,
} from "@/features/founder/bannerRule";

const BEFORE = Date.parse("2026-12-15T12:00:00Z");

describe("batch state", () => {
  it("turns on only with '1'; preview shows pages without banner or form", () => {
    expect(founderState("1", BEFORE, 0)).toEqual({
      mode: "on",
      visible: true,
      closed: null,
      banner: true,
      formAccepts: true,
    });
    expect(founderState("preview", BEFORE, 0)).toEqual({
      mode: "preview",
      visible: true,
      closed: null,
      banner: false,
      formAccepts: false,
    });
    for (const flag of [undefined, null, "", "0", "true", "on", " 1"]) {
      expect(founderState(flag, BEFORE, 0)).toMatchObject({
        mode: "off",
        visible: false,
        banner: false,
        formAccepts: false,
      });
    }
  });

  it("closes at 00:00 on 01/01 Brasília time, also in preview", () => {
    expect(FOUNDER_END).toBe(Date.parse("2027-01-01T03:00:00Z"));
    expect(founderState("1", FOUNDER_END - 1, 0).closed).toBeNull();
    expect(founderState("1", FOUNDER_END, 0)).toMatchObject({ closed: "ended", banner: false, formAccepts: true });
    expect(founderState("preview", FOUNDER_END, 0)).toMatchObject({ closed: "ended", visible: true });
  });

  it("sells out with 50 sales, but the form keeps accepting until the end of the grace period", () => {
    expect(founderState("1", BEFORE, 49)).toMatchObject({ closed: null, banner: true });
    expect(founderState("1", BEFORE, 50)).toMatchObject({ closed: "sold_out", banner: false, formAccepts: true });
    expect(founderState("1", FOUNDER_FORM_GRACE_END - 1, 50).formAccepts).toBe(true);
    expect(founderState("1", FOUNDER_FORM_GRACE_END, 0).formAccepts).toBe(false);
  });
});

describe("BR Code", () => {
  it("CRC16-CCITT matches the known vectors", () => {
    expect(crc16("123456789")).toBe("29B1");
    // Example from the Pix manual (BCB).
    const sample =
      "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304";
    expect(crc16(sample)).toBe("1D3D");
  });

  it("builds the static code of R$ 79,00 with the default holder and correct EMV fields", () => {
    const code = founderPixPayload({ FOUNDER_PIX_KEY: "pix@example.test" })!;
    const fields = parseEmv(code)!;
    expect(fields.get("00")).toBe("01");
    expect(parseEmv(fields.get("26")!)!.get("00")).toBe("br.gov.bcb.pix");
    expect(parseEmv(fields.get("26")!)!.get("01")).toBe("pix@example.test");
    expect(fields.get("52")).toBe("0000");
    expect(fields.get("53")).toBe("986");
    expect(fields.get("54")).toBe("79.00");
    expect(fields.get("58")).toBe("BR");
    expect(fields.get("59")).toBe("EUTIMEA");
    expect(fields.get("60")).toBe("BRASIL");
    expect(fields.get("62")).toBe("0503***");
    expect(validFounderBrCode(code)).toBe(true);
    expect(buildStaticPix("k", "José da Conceição Ãçõ e Mais Um Nome Longo", "São João del-Rei")).toContain(
      "5925JOSE DA CONCEICAO ACO E M",
    );
  });

  it("uses the ready-made code only if the CRC and amount check out; otherwise falls back to the key; with nothing, hides", () => {
    const ready = buildStaticPix("outra-chave@example.test", "FULANO", "RECIFE")!;
    expect(founderPixPayload({ FOUNDER_PIX_BRCODE: ready, FOUNDER_PIX_KEY: "pix@example.test" })).toBe(ready);
    const badCrc = ready.slice(0, -4) + (ready.endsWith("0000") ? "0001" : "0000");
    expect(validFounderBrCode(badCrc)).toBe(false);
    const tenReais = buildStaticPix("outra-chave@example.test", "FULANO", "RECIFE", "10.00")!;
    expect(validFounderBrCode(tenReais)).toBe(false);
    expect(founderPixPayload({ FOUNDER_PIX_BRCODE: tenReais, FOUNDER_PIX_KEY: "pix@example.test" })).toContain(
      "pix@example.test",
    );
    expect(founderPixPayload({ FOUNDER_PIX_BRCODE: badCrc })).toBeNull();
    expect(founderPixPayload({})).toBeNull();
  });
});

describe("official BR Code of the batch", () => {
  const OFFICIAL =
    "00020126640014br.gov.bcb.pix0117loja@example.test0221eutimea Lote Fundador520400005303986540579.005802BR5920MARIA EXEMPLO DA LUZ6008BRASILIA62210517EUTIMEAFUNDADOR276304F066";

  it("is accepted as is (CRC F066, 79.00) and takes priority over the key", () => {
    expect(crc16(OFFICIAL.slice(0, -4))).toBe("F066");
    expect(validFounderBrCode(OFFICIAL)).toBe(true);
    expect(founderPixPayload({ FOUNDER_PIX_BRCODE: OFFICIAL, FOUNDER_PIX_KEY: "outra@example.test" })).toBe(OFFICIAL);
  });

  it("displayed key and holder come from the payload itself, never from another variable", () => {
    expect(pixDetails(OFFICIAL)).toEqual({
      payload: OFFICIAL,
      key: "loja@example.test",
      holder: "Maria Exemplo da Luz",
    });
    expect(
      founderPix({
        FOUNDER_PIX_BRCODE: OFFICIAL,
        FOUNDER_PIX_KEY: "outra@example.test",
        FOUNDER_PIX_NAME: "OUTRO NOME",
      }),
    ).toEqual({ payload: OFFICIAL, key: "loja@example.test", holder: "Maria Exemplo da Luz" });
    // Generated from the key, the displayed key is also the payload's.
    expect(founderPix({ FOUNDER_PIX_KEY: " pix@example.test " })).toMatchObject({
      key: "pix@example.test",
      holder: "Eutimea",
    });
    expect(pixDetails("0002010000")).toBeNull();
  });

  it("gera o QR a partir desse payload", () => {
    const svg = qrSvg(OFFICIAL, "QR");
    expect(svg).toMatch(/^<svg class="qr"[^>]*viewBox="0 0 (\d+) \1"/);
    expect(svg).toContain('<path d="M');
    // Same matrix the library generates for this payload: each dark module becomes a square.
    const qr = qrcode(0, "M");
    qr.addData(OFFICIAL);
    qr.make();
    const n = qr.getModuleCount();
    expect(svg).toContain(`viewBox="0 0 ${n + 8} ${n + 8}"`);
    let dark = 0;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) dark++;
    expect(svg.match(/h1v1h-1z/g)).toHaveLength(dark);
  });
});

describe("web banner", () => {
  const base: BannerContext = {
    native: false,
    hostname: "eutimea.com",
    dev: false,
    path: "/",
    search: "",
    apiBanner: true,
    now: BEFORE,
    dismissed: false,
    account: "guest",
  };

  it("shows on the landing and on the logged-in app screens at eutimea.com", () => {
    for (const path of [
      "/",
      "/pt",
      "/en",
      "/es",
      "/settings",
      "/calendar",
      "/tasks",
      "/areas/abc",
      "/source/xyz",
      "/statistics",
    ]) {
      expect(showFounderBanner({ ...base, path }), path).toBe(true);
    }
  });

  it("never in the native app, outside the domain, on pages opened by the app's browser or on a flow return", () => {
    expect(showFounderBanner({ ...base, native: true })).toBe(false);
    expect(showFounderBanner({ ...base, hostname: "staging.eutimea.com" })).toBe(false);
    expect(showFounderBanner({ ...base, hostname: "localhost" })).toBe(false);
    expect(showFounderBanner({ ...base, hostname: "localhost", dev: true })).toBe(true);
    for (const path of [
      "/privacy",
      "/terms",
      "/support",
      "/delete-account",
      "/native-auth",
      "/verify-email",
      "/reset-password",
      "/login",
      "/signup",
      "/changelog",
      "/app",
      "/invite/x",
      "/friend/y",
      "/fundador",
    ]) {
      expect(bannerAllowedHere({ ...base, path }), path).toBe(false);
    }
    expect(showFounderBanner({ ...base, path: "/calendar", search: "?google=connection_failed" })).toBe(false);
    expect(showFounderBanner({ ...base, path: "/settings", search: "?checkout=success" })).toBe(false);
    expect(showFounderBanner({ ...base, path: "/", search: "?onboarding=resume&google=connected" })).toBe(false);
  });

  it("depends on the API, the date and not having been closed", () => {
    expect(showFounderBanner({ ...base, apiBanner: false })).toBe(false);
    expect(showFounderBanner({ ...base, now: FOUNDER_END })).toBe(false);
    expect(showFounderBanner({ ...base, dismissed: true })).toBe(false);
  });

  it("disappears for whoever already has premium or lifetime and does not flash while the plan loads", () => {
    expect(showFounderBanner({ ...base, account: "guest" })).toBe(true);
    expect(showFounderBanner({ ...base, path: "/settings", account: "free" })).toBe(true);
    expect(showFounderBanner({ ...base, path: "/settings", account: "premium" })).toBe(false);
    expect(showFounderBanner({ ...base, path: "/settings", account: "loading" })).toBe(false);
    const signed = { pending: false, signedIn: true };
    const plan = { pending: false, failed: false };
    expect(founderAudience({ pending: true, signedIn: false }, plan)).toBe("loading");
    expect(founderAudience({ pending: false, signedIn: false }, { ...plan, pending: true })).toBe("guest");
    expect(founderAudience(signed, { ...plan, pending: true })).toBe("loading");
    expect(founderAudience(signed, { ...plan, failed: true })).toBe("loading");
    expect(founderAudience(signed, { ...plan, status: "free" })).toBe("free");
    expect(founderAudience(signed, { ...plan, status: "canceled" })).toBe("free");
    expect(founderAudience(signed, { ...plan, status: "active" })).toBe("premium");
    expect(founderAudience(signed, { ...plan, status: "trialing" })).toBe("premium");
    expect(founderAudience(signed, { ...plan, status: "active", lifetime: true })).toBe("premium");
  });

  it("speaks all six languages, with reais only in pt, and switches to 'last hours' on 30/12", () => {
    expect(founderBannerCopy("pt-BR", BEFORE)).toEqual({
      text: "Lote Fundador 2027: eutimea Vitalício por R$ 79 (só até 31/12 ou 50 vagas)",
      action: "Garantir vaga",
      href: "/fundador",
    });
    expect(founderBannerCopy("en", BEFORE)).toEqual({
      text: "2027 Founder Batch: eutimea Lifetime for $19 (until Dec 31 or 50 spots)",
      action: "Claim spot",
      href: "/founder",
    });
    for (const language of ["es", "de", "fr", "it"]) {
      const copy = founderBannerCopy(language, BEFORE);
      expect(copy.href, language).toBe("/founder");
      expect(copy.text, language).not.toBe(founderBannerCopy("en", BEFORE).text);
      expect(copy.text, language).toMatch(/eutimea .*19/);
    }
    expect(founderBannerCopy("ja", BEFORE)).toEqual(founderBannerCopy("en", BEFORE));
    expect(founderBannerCopy("pt", FOUNDER_FINAL_HOURS).text).toBe(
      "Últimas horas: eutimea Vitalício por R$ 79 (até 31/12 às 23h59)",
    );
    expect(founderBannerCopy("de", FOUNDER_FINAL_HOURS).text).toBe(
      "Letzte Stunden: eutimea lebenslang für 19 US$ (bis 31.12., 23:59 BRT)",
    );
  });
});

describe("free text from the form", () => {
  it("control characters, line breaks, U+2028/U+2029 and bidi become a space", () => {
    expect(singleLine("Ana\r\n\nSilva\t14h")).toBe("Ana Silva 14h");
    expect(singleLine("a\u2028b\u2029c\u0085d\u000be\u0000f")).toBe("a b c d e f");
    expect(singleLine("x\u202eabc\u202cy\u2066z\u2069\u200ew\u061c")).toBe("x abc y z w");
    expect(singleLine("  José   da Conceição, 9h30  ")).toBe("José da Conceição, 9h30");
  });
});

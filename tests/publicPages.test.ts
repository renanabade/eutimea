import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import app from "../worker/index";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const env = {
  ASSETS: {
    fetch: async (input: Request | string) => {
      const url = new URL(typeof input === "string" ? input : input.url);
      if (url.pathname === "/index.html" || url.pathname === "/") {
        return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      }
      return new Response("missing", { status: 404 });
    },
  },
  APP_ENV: "test",
} as unknown as Parameters<typeof app.fetch>[1];
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

const get = async (path: string) => {
  const res = await app.fetch(new Request(`https://eutimea.com${path}`), env, ctx);
  return { res, body: await res.text() };
};

describe("/support", () => {
  it("responds without login, with its own title and without noindex", async () => {
    const { res, body } = await get("/support");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(body).toContain("<title>Suporte — eutimea</title>");
    expect(body).toContain('rel="canonical" href="https://eutimea.com/support"');
    expect(body).not.toContain("data-static-home");
  });
});

describe("landing page by language", () => {
  it.each([
    ["/en", "en", "en_US"],
    ["/es", "es", "es_ES"],
    ["/pt", "pt", "pt_BR"],
  ])("%s opens without login, indexable, in the language and with the alternates", async (path, lang, ogLocale) => {
    const { res, body } = await get(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(body).toContain(`<html lang="${lang}"`);
    expect(body).toContain(`<meta property="og:locale" content="${ogLocale}"`);
    expect(body).toContain(`rel="canonical" href="https://eutimea.com${path}"`);
    expect(body).toContain('hreflang="x-default" href="https://eutimea.com/"');
  });

  it("the other pages do not declare themselves a translation of the home page", async () => {
    for (const path of ["/support", "/settings"]) expect((await get(path)).body).not.toContain("hreflang=");
  });
});

describe("retest of batch 1 (#89)", () => {
  it.each([
    ["/termos", "/terms"],
    ["/suporte", "/support"],
    ["/estatisticas", "/statistics"],
    ["/financeiro", "/finance"],
    ["/hoje", "/"],
    ["/ajustes", "/settings"],
  ])("%s redirects with 301 to %s", async (from, to) => {
    const { res } = await get(from);
    expect(res.status).toBe(301);
    expect(new URL(res.headers.get("location")!, "https://eutimea.com").pathname).toBe(to);
  });

  it.each([
    ["/login", "Entrar — eutimea"],
    ["/signup", "Criar conta — eutimea"],
  ])("%s has its own title and canonical, out of the index", async (path, title) => {
    const { res, body } = await get(path);
    expect(res.status).toBe(200);
    expect(body).toContain(`<title>${title}</title>`);
    expect(body).toContain(`rel="canonical" href="https://eutimea.com${path}"`);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("the HTML document carries Cross-Origin-Resource-Policy", async () => {
    for (const path of ["/", "/support", "/settings"]) {
      expect((await get(path)).res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    }
  });
});

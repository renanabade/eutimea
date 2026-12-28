import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

describe("cache HTTP da API", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    await h.dispose();
  });

  it("marca respostas publicas e autenticadas como no-store", async () => {
    const health = await h.request(null, "GET", "/api/health");
    const user = await h.createUser();
    const sources = await h.request(user.token, "GET", "/api/sources");

    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(sources.headers.get("cache-control")).toBe("no-store");
  });

  it("mantem popups OAuth ligados a janela de origem", async () => {
    const health = await h.request(null, "GET", "/api/health");

    expect(health.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
  });

  // O captcha e o "entrar com Google" sao a UNICA porta de entrada de conta nova. Cada um
  // precisa da sua origem na diretiva certa: faltando uma, o widget nao desenha (ou desenha
  // sem estilo) e o cadastro morre em silencio, com o erro so no console de quem visita.
  it("libera Turnstile e Google Identity nas diretivas que cada um usa", async () => {
    const health = await h.request(null, "GET", "/api/health");
    const csp = health.headers.get("content-security-policy") ?? "";
    const diretiva = (nome: string) =>
      csp
        .split(";")
        .map((p) => p.trim())
        .find((p) => p.startsWith(`${nome} `)) ?? "";

    for (const nome of ["script-src", "connect-src", "frame-src"]) {
      expect(diretiva(nome)).toContain("https://challenges.cloudflare.com");
      expect(diretiva(nome)).toContain("https://accounts.google.com");
    }
    // A folha do botao do Google (accounts.google.com/gsi/style) cai em style-src.
    expect(diretiva("style-src")).toContain("https://accounts.google.com");
    expect(diretiva("img-src")).toContain("https://challenges.cloudflare.com");
  });

  // O HTML (/, /login, /signup) NAO passa pelo Worker: a camada de assets serve direto e usa
  // public/_headers. Ou seja, quem cobre a tela de login e aquele arquivo, nao o secureHeaders
  // acima — e foi exatamente ali que o CSP ficou pra tras (o botao do Google entrou em
  // style-src no Worker em 12/08 e o _headers nao acompanhou, deixando a folha do botao
  // bloqueada pra QUEM VISITA). Este teste amarra os dois: divergiu, quebra aqui.
  it("public/_headers repete o mesmo CSP do Worker (o HTML nao passa pelo Worker)", async () => {
    const { readFileSync } = await import("node:fs");
    const arquivo = readFileSync("public/_headers", "utf8");
    const linha = arquivo.split("\n").find((l) => l.trim().startsWith("Content-Security-Policy:"));
    expect(linha).toBeDefined();
    const cspAsset = linha!.split("Content-Security-Policy:")[1].trim();

    const health = await h.request(null, "GET", "/api/health");
    const cspWorker = health.headers.get("content-security-policy") ?? "";
    const norm = (csp: string) =>
      csp
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean)
        .sort()
        .join(" ; ");

    expect(norm(cspAsset)).toBe(norm(cspWorker));
  });
});

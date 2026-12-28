import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

describe("API HTTP cache", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    await h.dispose();
  });

  it("marks public and authenticated responses as no-store", async () => {
    const health = await h.request(null, "GET", "/api/health");
    const user = await h.createUser();
    const sources = await h.request(user.token, "GET", "/api/sources");

    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(sources.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps OAuth popups linked to the source window", async () => {
    const health = await h.request(null, "GET", "/api/health");

    expect(health.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
  });

  // The captcha and "sign in with Google" are the ONLY entry door for new accounts. Each needs its origin in the
  // right directive: if one is missing, the widget does not draw (or draws unstyled) and signup dies silently, with
  // the error only in the visitor's console.
  it("allows Turnstile and Google Identity in the directives each one uses", async () => {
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
    // The Google button sheet (accounts.google.com/gsi/style) falls under style-src.
    expect(diretiva("style-src")).toContain("https://accounts.google.com");
    expect(diretiva("img-src")).toContain("https://challenges.cloudflare.com");
  });

  // The HTML (/, /login, /signup) does NOT go through the Worker: the assets layer serves it directly and uses
  // public/_headers. So what covers the login screen is that file, not the secureHeaders above, and that is exactly
  // where the CSP fell behind (the Google button entered style-src in the Worker on 08/12 and _headers did not
  // follow, leaving the button sheet blocked for VISITORS). This test ties the two: if they diverge, it breaks
  // here.
  it("public/_headers repeats the same CSP as the Worker (the HTML does not go through the Worker)", async () => {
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

import { describe, expect, it, vi } from "vitest";
import app from "../worker/index";

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
const { inviteLinkPath, shareInviteUrl } = await import("../src/lib/native");

// #87: Universal Links and App Links for invitations only.
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const ASSETS = { fetch: async () => new Response("missing", { status: 404 }) };
const get = (path: string, vars: Record<string, string> = {}) =>
  app.fetch(new Request(`https://eutimea.com${path}`), { ASSETS, APP_ENV: "test", ...vars } as never, ctx);
const SHA = Array.from({ length: 32 }, (_, n) => n.toString(16).padStart(2, "0").toUpperCase()).join(":");

describe("association files", () => {
  it("the AASA lists the two invitation routes with the iOS bundle", async () => {
    const res = await get("/.well-known/apple-app-site-association", { APPLE_TEAM_ID: "ABCDE12345" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    const details = (await res.json()).applinks.details;
    expect(details).toEqual([
      {
        appIDs: ["ABCDE12345.com.eutimea.app"],
        components: [{ "/": "/invite/*" }, { "/": "/friend/*" }],
        appID: "ABCDE12345.com.eutimea.app",
        paths: ["/invite/*", "/friend/*"],
      },
    ]);
  });

  it("assetlinks publishes the Play SHA-256s and never a placeholder", async () => {
    const res = await get("/.well-known/assetlinks.json", { ANDROID_APP_SIGNING_SHA256: SHA.toLowerCase() });
    expect(res.status).toBe(200);
    expect((await res.json())[0].target).toEqual({
      namespace: "android_app",
      package_name: "com.eutimea",
      sha256_cert_fingerprints: [SHA],
    });
    for (const value of ["", "PREENCHER_SHA256"]) {
      expect((await get("/.well-known/assetlinks.json", { ANDROID_APP_SIGNING_SHA256: value })).status).toBe(404);
    }
    expect((await get("/.well-known/apple-app-site-association")).status).toBe(404);
  });
});

describe("link received by the app", () => {
  it("opens the invitation and ignores any other path", () => {
    const token = "a".repeat(64);
    const friendToken = "aB9_-".repeat(4) + "aB9_";
    expect(inviteLinkPath(`https://eutimea.com/invite/${token}`)).toBe(`/invite/${token}`);
    expect(inviteLinkPath(`https://eutimea.com/invite/${token}/`)).toBe(`/invite/${token}`);
    expect(inviteLinkPath(`https://eutimea.com/friend/${friendToken}/`)).toBe(`/friend/${friendToken}`);
    for (const url of [
      "https://eutimea.com/settings",
      "https://eutimea.com/friend/settings",
      `https://eutimea.com:3000/friend/${friendToken}`,
      `https://user@eutimea.com/friend/${friendToken}`,
      "https://eutimea.com/invite/",
      `https://evil.example/invite/${token}`,
      `http://eutimea.com/invite/${token}`,
      `https://eutimea.com/invite/${token}/../settings`,
      "com.eutimea.app://auth?code=x",
      "não é url",
    ]) {
      expect(inviteLinkPath(url), url).toBeNull();
    }
  });
});

describe("link shared in the app", () => {
  it("uses the server origin when the WebView runs on localhost", () => {
    vi.stubGlobal("window", { location: { origin: "https://localhost" } });
    try {
      const token = "aB9_".repeat(6);
      expect(shareInviteUrl(`/friend/${token}`)).toBe(`https://eutimea.com/friend/${token}`);
      const shareToken = "a".repeat(64);
      expect(shareInviteUrl(`/invite/${shareToken}`)).toBe(`https://eutimea.com/invite/${shareToken}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

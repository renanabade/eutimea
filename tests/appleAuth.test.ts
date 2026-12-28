// Sign in with Apple: the identity token is checked on the server (signature, issuer, audience,
// expiry, nonce), `sub` is the identity, an address that already has a password account links only
// after that password, and deleting the account revokes Apple's grant.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { makeHarness, registeredUser, type Harness } from "./helpers/worker";

const APP = "com.eutimea.app";
const WEB = "com.eutimea.web";
const encoder = new TextEncoder();
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = async (value: string) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", encoder.encode(value))).toString("hex");

let signing: CryptoKeyPair;
let publicJwk: JsonWebKey & { kid: string };
let applePem = "";
const kek = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");

beforeAll(async () => {
  signing = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  publicJwk = {
    ...(await crypto.subtle.exportKey("jwk", signing.publicKey)),
    kid: "test-key",
    alg: "RS256",
    use: "sig",
  };
  const ec = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", ec.privateKey)).toString("base64");
  applePem = `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`;
});

async function identityToken(claims: Record<string, unknown>, kid = "test-key") {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(encoder.encode(JSON.stringify({ alg: "RS256", kid })));
  const body = b64url(
    encoder.encode(JSON.stringify({ iss: "https://appleid.apple.com", aud: APP, iat: now, exp: now + 600, ...claims })),
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signing.privateKey, encoder.encode(`${head}.${body}`)),
  );
  return `${head}.${body}.${b64url(signature)}`;
}

/** Apple's endpoints: published keys, code exchange and revocation. */
function appleServer() {
  const revoked: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/auth/keys")) return Response.json({ keys: [publicJwk] });
    if (url.endsWith("/auth/token"))
      return Response.json({ refresh_token: "apple-refresh-1", access_token: "a", id_token: "x" });
    if (url.endsWith("/auth/revoke")) {
      revoked.push(String(new URLSearchParams(String(init?.body)).get("token")));
      return new Response(null, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { revoked };
}

let h: Harness;
let device = 0;
/** Each sign-in from its own address, so the login rate limit stays out of the way. */
const ip = () => ({ "CF-Connecting-IP": `10.9.${Math.floor(++device / 250)}.${device % 250}` });
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});

describe("Sign in with Apple in the iOS app", () => {
  it("creates the account from a verified token and finds it again by sub", async () => {
    appleServer();
    h = await makeHarness();
    const nonce = "a".repeat(64);
    const token = await identityToken({
      sub: "apple-ana",
      email: "Ana@privaterelay.appleid.com",
      email_verified: true,
      nonce: await sha256(nonce),
    });
    const created = await h.request(
      null,
      "POST",
      "/api/auth/apple",
      { identity_token: token, nonce, display_name: "Ana", locale: "pt" },
      ip(),
    );
    expect(created.status).toBe(200);
    expect(created.headers.get("set-cookie")).toContain("HttpOnly");
    expect(created.json.user.email).toBe("ana@privaterelay.appleid.com");
    const identity = await h.db
      .prepare("SELECT provider_uid, email FROM auth_identities WHERE user_id = ?1 AND provider = 'apple'")
      .bind(created.json.user.id)
      .first();
    expect(identity).toEqual({ provider_uid: "apple-ana", email: "ana@privaterelay.appleid.com" });

    const again = await h.request(null, "POST", "/api/auth/apple", { identity_token: token, nonce }, ip());
    expect(again.json.user.id).toBe(created.json.user.id);
  });

  it("refuses a token for another nonce, another audience, an unknown key or past its expiry", async () => {
    appleServer();
    h = await makeHarness();
    const nonce = "b".repeat(64);
    const hashed = await sha256(nonce);
    const cases = [
      await identityToken({ sub: "s", nonce: await sha256("c".repeat(64)) }),
      await identityToken({ sub: "s", nonce: hashed, aud: "com.someone.else" }),
      await identityToken({ sub: "s", nonce: hashed }, "other-key"),
      await identityToken({ sub: "s", nonce: hashed, exp: Math.floor(Date.now() / 1000) - 5 }),
      (await identityToken({ sub: "s", nonce: hashed })).replace(/\.[^.]+$/, ".AAAA"),
    ];
    for (const token of cases) {
      const response = await h.request(null, "POST", "/api/auth/apple", { identity_token: token, nonce }, ip());
      expect(response.status).toBe(401);
      expect(response.json.error).toBe("invalid_apple_credential");
    }
    expect(
      (await h.db.prepare("SELECT COUNT(*) AS n FROM auth_identities WHERE provider = 'apple'").first<{ n: number }>())
        ?.n,
    ).toBe(0);
  });

  it("links an existing password account only after its password", async () => {
    appleServer();
    h = await makeHarness();
    expect(
      (
        await h.request(null, "POST", "/api/auth/register", {
          email: "bia@example.com",
          password: "corrente-azul-9",
          display_name: "Bia",
        })
      ).status,
    ).toBe(201);
    await h.confirmSignup("bia@example.com");
    const nonce = "d".repeat(64);
    const token = await identityToken({
      sub: "apple-bia",
      email: "bia@example.com",
      email_verified: "true",
      nonce: await sha256(nonce),
    });
    const guarded = await h.request(null, "POST", "/api/auth/apple", { identity_token: token, nonce }, ip());
    expect(guarded.status).toBe(409);
    expect(guarded.json.error).toBe("apple_link_password_required");
    expect(
      (
        await h.request(
          null,
          "POST",
          "/api/auth/apple",
          { identity_token: token, nonce, password: "errada-errada-1" },
          ip(),
        )
      ).status,
    ).toBe(401);
    const linked = await h.request(
      null,
      "POST",
      "/api/auth/apple",
      { identity_token: token, nonce, password: "corrente-azul-9" },
      ip(),
    );
    expect(linked.status).toBe(200);
    expect(linked.json.user.id).toBe((await registeredUser(h, "bia@example.com")).id);
  });

  it("keeps Apple's refresh token sealed and revokes it when the account is deleted", async () => {
    const apple = appleServer();
    h = await makeHarness({
      GOOGLE_TOKEN_KEK: kek,
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_KEY_ID: "KEY1234567",
      APPLE_PRIVATE_KEY: applePem,
    });
    const nonce = "e".repeat(64);
    const token = await identityToken({
      sub: "apple-caio",
      email: "caio@example.com",
      email_verified: true,
      nonce: await sha256(nonce),
    });
    const created = await h.request(
      null,
      "POST",
      "/api/auth/apple",
      { identity_token: token, nonce, authorization_code: "code-1" },
      ip(),
    );
    expect(created.status).toBe(200);
    const stored = await h.db
      .prepare("SELECT client_id, envelope FROM apple_tokens WHERE user_id = ?1")
      .bind(created.json.user.id)
      .first<{ client_id: string; envelope: string }>();
    expect(stored?.client_id).toBe(APP);
    expect(stored?.envelope).toMatch(/^v1\./);
    expect(stored?.envelope).not.toContain("apple-refresh-1");

    const cookie = (created.headers.get("set-cookie") ?? "").match(/eut_session=([^;]+)/)?.[1];
    const deleted = await h.request(cookie ?? null, "DELETE", "/api/auth/me", {});
    expect(deleted.status).toBe(200);
    expect(apple.revoked).toEqual(["apple-refresh-1"]);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM apple_tokens").first<{ n: number }>())?.n).toBe(0);
  });
});

describe("Sign in with Apple on the web", () => {
  it("goes to Apple only when configured and comes back signed in to the page it left", async () => {
    appleServer();
    h = await makeHarness({ APPLE_SERVICES_ID: WEB, APP_URL: "https://eutimea.test" });
    const off = await h.requestWithEnv(
      { APPLE_SERVICES_ID: undefined },
      null,
      "GET",
      "/api/auth/apple/start?next=/native-auth",
    );
    expect(off.status).toBe(302);
    expect(off.headers.get("location")).toBe("/login?apple=unavailable");

    const start = await h.request(null, "GET", "/api/auth/apple/start?next=%2Fnative-auth%3Fstate%3Dx&locale=pt");
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get("location")!);
    expect(authorize.origin).toBe("https://appleid.apple.com");
    expect(authorize.searchParams.get("client_id")).toBe(WEB);
    expect(authorize.searchParams.get("redirect_uri")).toBe("https://eutimea.test/api/auth/apple/callback");
    expect(start.headers.get("set-cookie")).toMatch(/SameSite=None/i);
    const stateCookie = start.headers.get("set-cookie")!.match(/eut_apple_state=([^;]+)/)![1]!;
    const pending = JSON.parse(Buffer.from(stateCookie, "base64url").toString()) as { state: string; nonce: string };
    expect(await sha256(pending.nonce)).toBe(authorize.searchParams.get("nonce"));

    // Apple posts a form from its own origin; the state cookie, not the Origin header, vouches for it.
    const callback = (state: string, idToken: string) =>
      h.requestRaw(
        null,
        "POST",
        "/api/auth/apple/callback",
        new URLSearchParams({
          state,
          code: "web-code",
          id_token: idToken,
          user: JSON.stringify({ name: { firstName: "Davi", lastName: "Reis" } }),
        }).toString(),
        {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://appleid.apple.com",
          cookie: `eut_apple_state=${stateCookie}`,
        },
      );
    const token = await identityToken({
      sub: "apple-davi",
      email: "davi@example.com",
      email_verified: true,
      nonce: authorize.searchParams.get("nonce"),
      aud: WEB,
    });

    const wrongState = await callback("other-state", token);
    expect(wrongState.status).toBe(303);
    expect(wrongState.headers.get("location")).toBe("/login?apple=failed");

    const ok = await callback(pending.state, token);
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/native-auth?state=x");
    expect(ok.headers.get("set-cookie")).toContain("eut_session=");
    const user = await h.db
      .prepare(
        "SELECT u.display_name, u.locale FROM users u JOIN auth_identities a ON a.user_id = u.id WHERE a.provider = 'apple' AND a.provider_uid = 'apple-davi'",
      )
      .first();
    expect(user).toEqual({ display_name: "Davi Reis", locale: "pt" });
  });

  it("never sends the person to another site after Apple", async () => {
    appleServer();
    h = await makeHarness({ APPLE_SERVICES_ID: WEB });
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      const start = await h.request(null, "GET", `/api/auth/apple/start?next=${encodeURIComponent(next)}`);
      const cookie = start.headers.get("set-cookie")!.match(/eut_apple_state=([^;]+)/)![1]!;
      expect(JSON.parse(Buffer.from(cookie, "base64url").toString()).next).toBe("/");
    }
  });
});

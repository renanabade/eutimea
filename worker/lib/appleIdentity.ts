import type { Env } from "../env";

const APPLE = "https://appleid.apple.com";
/** The iOS app: audience of identity tokens from the native sheet. */
export const APPLE_BUNDLE_ID = "com.eutimea.app";

export interface AppleIdentity {
  sub: string;
  /** Verified address, often a private relay one; null when Apple sent none. */
  email: string | null;
  audience: string;
}

type AppleKey = JsonWebKey & { kid?: string };
let keyCache: { keys: AppleKey[]; at: number } | null = null;

async function appleKeys(refresh = false): Promise<AppleKey[]> {
  if (!refresh && keyCache && Date.now() - keyCache.at < 3_600_000) return keyCache.keys;
  const response = await fetch(`${APPLE}/auth/keys`);
  if (!response.ok) throw new Error("apple_keys_unavailable");
  const body = (await response.json()) as { keys?: AppleKey[] };
  keyCache = { keys: body.keys ?? [], at: Date.now() };
  return keyCache.keys;
}

function bytes(segment: string): Uint8Array {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function base64Url(data: Uint8Array): string {
  let raw = "";
  for (const byte of data) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function json(segment: string): Record<string, unknown> | null {
  try {
    return JSON.parse(new TextDecoder().decode(bytes(segment))) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Checks an identity token from Apple on the server: RS256 signature against Apple's published
 * keys, issuer, audience (the app or the web Services ID), expiry and the one-time nonce, whose
 * SHA-256 the client sent to Apple. `sub`, never the e-mail, is the stable Apple identity.
 */
export async function verifyAppleIdentityToken(
  token: string,
  rawNonce: string,
  audiences: string[],
): Promise<AppleIdentity | null> {
  try {
    const [head, body, signature] = token.split(".");
    if (!head || !body || !signature) return null;
    const header = json(head);
    const claims = json(body);
    if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string") return null;
    let jwk = (await appleKeys()).find((key) => key.kid === header.kid);
    if (!jwk) jwk = (await appleKeys(true)).find((key) => key.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "verify",
    ]);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      bytes(signature),
      new TextEncoder().encode(`${head}.${body}`),
    );
    const now = Math.floor(Date.now() / 1000);
    if (
      !valid ||
      claims.iss !== APPLE ||
      typeof claims.aud !== "string" ||
      !audiences.includes(claims.aud) ||
      typeof claims.exp !== "number" ||
      claims.exp <= now ||
      typeof claims.sub !== "string" ||
      !claims.sub ||
      claims.nonce !== (await sha256Hex(rawNonce))
    )
      return null;
    const verified = claims.email_verified === true || claims.email_verified === "true";
    const email = verified && typeof claims.email === "string" ? claims.email.trim().toLowerCase() : null;
    return { sub: claims.sub, email, audience: claims.aud };
  } catch (error) {
    console.error("apple_identity_error", error);
    return null;
  }
}

/** The client secret Apple asks for: a short ES256 JWT signed with the Sign in with Apple key. */
async function clientSecret(env: Env, clientId: string): Promise<string | null> {
  if (!env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_PRIVATE_KEY) return null;
  const pem = env.APPLE_PRIVATE_KEY.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", bytes(pem), { name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ]);
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => base64Url(new TextEncoder().encode(JSON.stringify(value)));
  const unsigned = `${encode({ alg: "ES256", kid: env.APPLE_KEY_ID })}.${encode({ iss: env.APPLE_TEAM_ID, iat: now, exp: now + 300, aud: APPLE, sub: clientId })}`;
  // WebCrypto signs ECDSA as raw r||s, which is what ES256 wants.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(unsigned)),
  );
  return `${unsigned}.${base64Url(signature)}`;
}

/**
 * Trades the one-time authorization code for Apple's refresh token, kept only to revoke it when
 * the account is deleted. Without the Sign in with Apple key configured, nothing is kept.
 */
export async function exchangeAppleCode(
  env: Env,
  code: string,
  clientId: string,
  redirectUri?: string,
): Promise<string | null> {
  try {
    const secret = await clientSecret(env, clientId);
    if (!secret) return null;
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      code,
      grant_type: "authorization_code",
    });
    if (redirectUri) form.set("redirect_uri", redirectUri);
    const response = await fetch(`${APPLE}/auth/token`, { method: "POST", body: form });
    if (!response.ok) return null;
    const body = (await response.json()) as { refresh_token?: string };
    return body.refresh_token ?? null;
  } catch (error) {
    console.error("apple_code_error", error);
    return null;
  }
}

/** Account deletion: tells Apple to drop this app's grant (App Review guideline 5.1.1(v)). */
export async function revokeAppleToken(env: Env, refreshToken: string, clientId: string): Promise<boolean> {
  try {
    const secret = await clientSecret(env, clientId);
    if (!secret) return false;
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      token: refreshToken,
      token_type_hint: "refresh_token",
    });
    const response = await fetch(`${APPLE}/auth/revoke`, { method: "POST", body: form });
    return response.ok;
  } catch (error) {
    console.error("apple_revoke_error", error);
    return false;
  }
}

/** Where Apple sends the person back on the web: form_post to our callback. */
export function appleAuthorizeUrl(env: Env, state: string, hashedNonce: string): string | null {
  if (!env.APPLE_SERVICES_ID) return null;
  const url = new URL(`${APPLE}/auth/authorize`);
  url.search = new URLSearchParams({
    response_type: "code id_token",
    response_mode: "form_post",
    client_id: env.APPLE_SERVICES_ID,
    redirect_uri: appleRedirectUri(env),
    scope: "name email",
    state,
    nonce: hashedNonce,
  }).toString();
  return url.toString();
}

export const appleRedirectUri = (env: Env) => `${env.APP_URL ?? "http://localhost:8787"}/api/auth/apple/callback`;

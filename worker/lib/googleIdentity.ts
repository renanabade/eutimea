import type { Env } from "../env";

interface TokenInfoResponse {
  aud?: string;
  iss?: string;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
  exp?: string;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
}

/**
 * Accepted audiences: the web client (GOOGLE_CLIENT_ID, also the Android `serverClientId`, so the Android app token
 * comes with it) plus the extra clients in GOOGLE_CLIENT_IDS, comma-separated (e.g. the iOS client). Without
 * GOOGLE_CLIENT_IDS, only the web client applies, as before.
 */
export function googleAudiences(env: Pick<Env, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_IDS">): string[] {
  const extra = (env.GOOGLE_CLIENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return [...new Set([env.GOOGLE_CLIENT_ID?.trim() ?? "", ...extra].filter(Boolean))];
}

/** Validates the ID token on the server. `sub`, never the email, is the stable Google identity. */
export async function verifyGoogleCredential(env: Env, credential: string): Promise<GoogleIdentity | null> {
  const audiences = googleAudiences(env);
  if (audiences.length === 0) return null;
  try {
    const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!response.ok) return null;
    const token = (await response.json()) as TokenInfoResponse;
    const issuerOk = token.iss === "accounts.google.com" || token.iss === "https://accounts.google.com";
    const verified = token.email_verified === true || token.email_verified === "true";
    const notExpired = Number(token.exp ?? 0) > Math.floor(Date.now() / 1000);
    if (
      !token.aud ||
      !audiences.includes(token.aud) ||
      !issuerOk ||
      !verified ||
      !notExpired ||
      !token.sub ||
      !token.email
    )
      return null;
    return {
      sub: token.sub,
      email: token.email.trim().toLowerCase(),
      name: token.name?.trim() || null,
    };
  } catch (error) {
    console.error("google_identity_error", error);
    return null;
  }
}

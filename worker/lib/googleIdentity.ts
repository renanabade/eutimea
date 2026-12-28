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
 * Audiences aceitas: o client web (GOOGLE_CLIENT_ID, também o `serverClientId` do Android, então o
 * token do app Android vem com ele) mais os clients extras de GOOGLE_CLIENT_IDS, separados por
 * vírgula (ex.: o client iOS). Sem GOOGLE_CLIENT_IDS, vale só o client web, como antes.
 */
export function googleAudiences(env: Pick<Env, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_IDS">): string[] {
  const extra = (env.GOOGLE_CLIENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return [...new Set([env.GOOGLE_CLIENT_ID?.trim() ?? "", ...extra].filter(Boolean))];
}

/** Valida o ID token no servidor. `sub`, e nunca e-mail, é a identidade estável do Google. */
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

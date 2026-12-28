// worker/founder/unsubscribe.ts — link de descadastro assinado (sem e-mail na URL).
// t = HMAC-SHA256(MARKETING_UNSUB_SECRET, user_id) em hexadecimal.

import { safeEqualStrings } from "../lib/safeEqual";

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function unsubscribeToken(secret: string, userId: string): Promise<string> {
  return hmacHex(secret, `marketing-unsubscribe:${userId}`);
}

export async function validUnsubscribeToken(
  secret: string | undefined,
  userId: string,
  token: string,
): Promise<boolean> {
  if (!secret || !userId || !token) return false;
  return safeEqualStrings(token, await unsubscribeToken(secret, userId));
}

export async function unsubscribeLink(
  base: string,
  secret: string,
  userId: string,
  lang: "pt" | "en",
): Promise<string> {
  const url = new URL("/api/public/unsubscribe", base);
  url.searchParams.set("u", userId);
  url.searchParams.set("t", await unsubscribeToken(secret, userId));
  url.searchParams.set("l", lang);
  return url.href;
}

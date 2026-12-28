// Web Push sem conteúdo (RFC 8030 + VAPID, RFC 8292). Sem payload não há cifra de mensagem: o
// navegador acorda o service worker, que mostra um texto fixo. Assinatura ES256 pelo WebCrypto.
import type { Env } from "../env";

/** Serviços de push dos navegadores. O Worker só faz POST nesses hosts (sem SSRF). */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
export function isPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

export function webPushConfigured(env: Pick<Env, "VAPID_PUBLIC_KEY" | "VAPID_PRIVATE_JWK">): boolean {
  return !!env.VAPID_PUBLIC_KEY && !!env.VAPID_PRIVATE_JWK;
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const text = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

let signingKey: { jwk: string; key: Promise<CryptoKey> } | null = null;
function privateKey(jwk: string): Promise<CryptoKey> {
  if (signingKey?.jwk !== jwk)
    signingKey = {
      jwk,
      key: crypto.subtle.importKey("jwk", JSON.parse(jwk), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]),
    };
  return signingKey.key;
}

async function vapidHeader(env: Env, endpoint: string, now: Date): Promise<string> {
  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1000) + 12 * 3600,
    sub: "mailto:support@eutimea.com",
  };
  const unsigned = `${text({ typ: "JWT", alg: "ES256" })}.${text(claims)}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    await privateKey(env.VAPID_PRIVATE_JWK!),
    new TextEncoder().encode(unsigned),
  );
  return `vapid t=${unsigned}.${b64url(signature)}, k=${env.VAPID_PUBLIC_KEY}`;
}

export type PushResult = "sent" | "gone" | "failed";

/** Um aviso sem conteúdo. 404/410: a inscrição acabou e deve ser apagada. */
/** Manda um push vazio a todos os aparelhos inscritos da conta; tira os que o serviço diz que sumiram. */
export async function pushToUser(env: Env, userId: string, now = new Date()): Promise<boolean> {
  if (!webPushConfigured(env)) return false;
  const endpoints = (
    await env.DB.prepare("SELECT endpoint FROM push_subscriptions WHERE user_id=?1")
      .bind(userId)
      .all<{ endpoint: string }>()
  ).results;
  let delivered = false;
  for (const { endpoint } of endpoints) {
    const result = await sendEmptyPush(env, endpoint, now);
    if (result === "gone")
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?1").bind(endpoint).run();
    if (result === "sent") delivered = true;
  }
  return delivered;
}

export async function sendEmptyPush(env: Env, endpoint: string, now = new Date()): Promise<PushResult> {
  if (!webPushConfigured(env) || !isPushEndpoint(endpoint)) return "failed";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidHeader(env, endpoint, now),
      TTL: "3600",
      Urgency: "normal",
      "Content-Length": "0",
    },
  }).catch(() => null);
  if (!response) return "failed";
  if (response.status === 404 || response.status === 410) return "gone";
  return response.ok ? "sent" : "failed";
}

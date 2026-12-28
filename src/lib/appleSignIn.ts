import { Capacitor, registerPlugin } from "@capacitor/core";

interface ApplePlugin {
  signIn(options: {
    nonce: string;
  }): Promise<{ identityToken: string; authorizationCode?: string; user: string; name?: string }>;
}
const plugin = registerPlugin<ApplePlugin>("EutimeaApple");

/** The iOS app signs in with Apple through the system sheet (EutimeaApplePlugin.swift). */
export const nativeAppleAvailable = () => Capacitor.getPlatform() === "ios";

/** On the web the round trip needs the Services ID on the Worker; the build says whether there is one. */
export const webAppleAvailable = () => !Capacitor.isNativePlatform() && Boolean(import.meta.env.VITE_APPLE_SERVICES_ID);

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** The sheet gets the SHA-256 of a one-time nonce; the Worker receives the nonce itself and checks it. */
export async function nativeAppleCredential() {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
  const hashed = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(nonce))));
  const result = await plugin.signIn({ nonce: hashed });
  return {
    identity_token: result.identityToken,
    nonce,
    authorization_code: result.authorizationCode,
    display_name: result.name?.trim().slice(0, 80) || undefined,
  };
}

/** True when the person closed the Apple sheet: nothing to report. */
export const appleCanceled = (error: unknown) => error instanceof Error && error.message === "canceled";

/** Web: Apple answers to /api/auth/apple/callback, which comes back to [next] signed in. */
export function startWebApple(
  next: string,
  context: { locale?: string; region?: string | null; time_zone?: string | null },
) {
  const params = new URLSearchParams({ next });
  if (context.locale) params.set("locale", context.locale);
  if (context.region) params.set("region", context.region);
  if (context.time_zone) params.set("tz", context.time_zone);
  window.location.assign(`/api/auth/apple/start?${params.toString()}`);
}

import { Capacitor } from "@capacitor/core";
import { closeTopBackLayer } from "./backLayers";

export const isNativeApp = () => Capacitor.isNativePlatform();
export const NATIVE_AUTH_EVENT = "eut:native-authenticated";
export const NATIVE_GOOGLE_CALENDAR_EVENT = "eut:native-google-calendar-return";
// Development builds of the app may talk to a local Worker (adb reverse → http://localhost:8787)
// for end-to-end tests with synthetic accounts. A production build always uses eutimea.com.
const LOCAL_ORIGIN = import.meta.env.MODE === "development" ? import.meta.env.VITE_NATIVE_API_ORIGIN : undefined;
const WEBSITE_ORIGIN = "https://eutimea.com";
const API_ORIGIN = LOCAL_ORIGIN && /^http:\/\/localhost:\d+$/.test(LOCAL_ORIGIN) ? LOCAL_ORIGIN : WEBSITE_ORIGIN;
const PENDING = "eut:native-auth-pending";
const GOOGLE_PENDING = "eut:native-google-calendar-pending";
let installed = false;
let exchanging = false;
let nativeAuthFailed = false;

/** On a cold return the error happens before React mounts: the sign-in screen reads this on opening. */
export const nativeAuthHasFailed = () => nativeAuthFailed;

/**
 * Exit from /native-auth without signing in: goes back to the app. Never the site's /, which has pricing and
 * checkout.
 */
export const NATIVE_AUTH_CANCEL_URL = "com.eutimea.app://auth?error=cancelled";
export function failNativeAuth() {
  nativeAuthFailed = true;
  window.dispatchEvent(new Event("eut:native-auth-error"));
}

/** The WebView origin only serves the assets. The link must point to the server that issued the token. */
export function shareInviteUrl(path: `/invite/${string}` | `/friend/${string}`): string {
  return new URL(path, isNativeApp() ? API_ORIGIN : window.location.origin).href;
}

export function isInvitePath(path: string): boolean {
  // Sharing uses hex; friendships use 18 bytes in base64url, without padding.
  return /^\/(?:invite\/[0-9a-fA-F]{32,128}|friend\/[A-Za-z0-9_-]{24})\/?$/.test(path);
}

/** App Links and Universal Links open sharing or friendship invites. */
export function inviteLinkPath(url: string): string | null {
  try {
    const link = new URL(url);
    if (link.origin !== WEBSITE_ORIGIN || link.username || link.password || !isInvitePath(link.pathname)) return null;
    return link.pathname.replace(/\/$/, "");
  } catch {
    return null;
  }
}

/** Keep bundled assets local. Only API calls use native HTTP, whose cookie jar retains
 * the server's HttpOnly cookie. No session token is copied into JavaScript storage. */
export async function initializeNativeApp() {
  if (!isNativeApp() || installed) return;
  installed = true;
  const [{ App }, { Browser }] = await Promise.all([import("@capacitor/app"), import("@capacitor/browser")]);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.origin === window.location.origin && url.pathname.startsWith("/api/")) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      headers.set("Origin", API_ORIGIN);
      // The app has no Turnstile: the server applies its own limits to this client (worker/routes/auth.ts).
      headers.set("X-Eutimea-Client", "native");
      const target = API_ORIGIN + url.pathname + url.search;
      return nativeFetch(input instanceof Request ? new Request(target, input) : target, { ...init, headers });
    }
    return nativeFetch(input, init);
  };
  const handleUrl = async ({ url }: { url: string }) => {
    const invite = inviteLinkPath(url);
    if (invite) {
      window.location.assign(invite);
      return;
    }
    const callback = new URL(url);
    if (callback.protocol !== "com.eutimea.app:" || callback.hostname !== "auth" || exchanging) return;
    if (callback.searchParams.has("google_receipt")) {
      const saved = localStorage.getItem(GOOGLE_PENDING);
      if (!saved) return;
      const pending = JSON.parse(saved) as { state: string; verifier: string; accountId: string; expires: number };
      if (pending.expires < Date.now() || pending.state !== callback.searchParams.get("state")) return;
      exchanging = true;
      try {
        const me = await fetch("/api/auth/me", { credentials: "include" });
        const identity = (await me.json()) as { user?: { id?: string } };
        if (!me.ok || identity.user?.id !== pending.accountId) throw new Error("account_mismatch");
        const response = await fetch("/api/google-calendar/native-result", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ receipt: callback.searchParams.get("google_receipt"), verifier: pending.verifier }),
        });
        if (!response.ok) throw new Error("google_result_failed");
        // A receipt from the old introduction may still say "onboarding": the result belongs to the Calendar.
        const result = (await response.json()) as {
          result: "connected" | "connection_failed";
          return_to: "onboarding" | null;
        };
        localStorage.removeItem(GOOGLE_PENDING);
        await Browser.close().catch(() => {});
        window.dispatchEvent(new CustomEvent(NATIVE_GOOGLE_CALENDAR_EVENT, { detail: result }));
        window.location.assign(`/calendar?google=${result.result}`);
      } catch {
        window.dispatchEvent(new Event("eut:native-google-calendar-error"));
      } finally {
        exchanging = false;
      }
      return;
    }
    if (callback.searchParams.get("error") === "cancelled") {
      localStorage.removeItem(PENDING);
      await Browser.close().catch(() => {});
      return;
    }
    // localStorage, like Google's: Android usually kills the app while the person signs in through the browser, and
    // the return opens a new process. With sessionStorage the return arrived without the request and silently went
    // back to the sign-in screen, in a loop.
    const saved = localStorage.getItem(PENDING);
    const pending = saved ? (JSON.parse(saved) as { state: string; verifier: string; expires: number }) : null;
    if (!pending || pending.expires < Date.now() || pending.state !== callback.searchParams.get("state")) {
      failNativeAuth();
      return;
    }
    exchanging = true;
    try {
      const response = await fetch("/api/auth/native/exchange", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: callback.searchParams.get("code"),
          verifier: pending.verifier,
          platform: Capacitor.getPlatform() === "ios" ? "ios" : "android",
        }),
      });
      if (!response.ok) throw new Error("native_auth_failed");
      localStorage.removeItem(PENDING);
      await Browser.close().catch(() => {});
      window.dispatchEvent(new Event(NATIVE_AUTH_EVENT));
    } catch {
      failNativeAuth();
    } finally {
      exchanging = false;
    }
  };
  await App.addListener("appUrlOpen", handleUrl);
  await App.addListener("appStateChange", ({ isActive }) => {
    if (isActive) window.dispatchEvent(new Event("focus"));
  });
  await App.addListener("backButton", ({ canGoBack }) => {
    if (closeTopBackLayer()) return;
    if (canGoBack) window.history.back();
    else void App.minimizeApp();
  });
  const launch = await App.getLaunchUrl();
  if (launch) await handleUrl(launch);
}

/** The verifier only proves possession of the device when consuming a single-use receipt. */
export async function beginNativeGoogleCalendar(
  accountId: string,
  authorizationUrl: (challenge: string) => Promise<string>,
) {
  if (!isNativeApp()) throw new Error("native_only");
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const challenge = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  const url = new URL(await authorizationUrl(challenge));
  const state = url.searchParams.get("state");
  if (url.protocol !== "https:" || url.hostname !== "accounts.google.com" || !state?.startsWith("native."))
    throw new Error("invalid_google_authorization_url");
  localStorage.setItem(
    GOOGLE_PENDING,
    JSON.stringify({ accountId, verifier, state, expires: Date.now() + 10 * 60_000 }),
  );
  try {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url: url.href });
  } catch (error) {
    localStorage.removeItem(GOOGLE_PENDING);
    throw error;
  }
}

export async function beginNativeLogin() {
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  const challenge = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const state = crypto.randomUUID();
  nativeAuthFailed = false;
  // 30 min: creating an account and confirming the email in the browser fits in that; the server code lasts 5.
  localStorage.setItem(PENDING, JSON.stringify({ verifier, state, expires: Date.now() + 30 * 60_000 }));
  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url: `${API_ORIGIN}/native-auth?challenge=${challenge}&state=${state}` });
}

/**
 * Terms and Privacy in the app (#86): internal tab (SFSafariViewController / Custom Tabs), closing returns to the
 * same place. Navigating the WebView to the page lost the form and the paywall.
 */
export async function openLegalPage(page: "terms" | "privacy") {
  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url: `${API_ORIGIN}/${page}` });
}

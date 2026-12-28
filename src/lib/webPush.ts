// Web push for the daily reminder (#73), browser only. Uses the existing service worker (offline-assets-sw.js) and
// never asks permission on its own: only when the person turns the reminder on.
import { Capacitor } from "@capacitor/core";
import { api } from "./api";
import { registerOfflineAssets } from "./offlineAssets";

/** On iPhone/iPad web push only exists with the app installed on the home screen (iOS 16.4+). */
function iosWithoutHomeScreenApp(): boolean {
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches;
  return ios && !standalone;
}

export function webPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    !Capacitor.isNativePlatform() &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window &&
    !iosWithoutHomeScreenApp()
  );
}

let keyPromise: Promise<string | null> | null = null;
/** Without a key configured on the server, the web offers nothing. */
export function webPushKey(): Promise<string | null> {
  keyPromise ??= api
    .get<{ key: string | null }>("/push/key")
    .then((r) => r.key)
    .catch(() => {
      keyPromise = null;
      return null;
    });
  return keyPromise;
}

const fromB64url = (value: string) => {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4));
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
};

async function registration(): Promise<ServiceWorkerRegistration | null> {
  const registered = await registerOfflineAssets();
  return registered ? navigator.serviceWorker.ready : null;
}

export type WebPushResult = "on" | "denied" | "unavailable";

/** Asks browser permission, subscribes this device and saves time and days in the account. */
export async function enableWebDailyReminder(remindAt: string, dow: number[]): Promise<WebPushResult> {
  if (!webPushSupported()) return "unavailable";
  const key = await webPushKey();
  if (!key) return "unavailable";
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  const reg = await registration();
  if (!reg) return "unavailable";
  const subscription =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(key) }));
  await api.post("/push/subscribe", { endpoint: subscription.endpoint, remind_at: remindAt, dow });
  return "on";
}

export async function updateWebDailyReminder(remindAt: string, dow: number[]): Promise<void> {
  await api.put("/push/daily", { remind_at: remindAt, dow });
}

/** Turns off on this device: deletes the subscription on the server and in the browser. */
export async function disableWebDailyReminder(): Promise<void> {
  const reg = webPushSupported() ? await registration() : null;
  const subscription = await reg?.pushManager.getSubscription();
  await api.del("/push/subscribe", subscription ? { endpoint: subscription.endpoint } : {});
  await subscription?.unsubscribe().catch(() => false);
}

/** Is this device already subscribed? */
export async function webDailyReminderActive(): Promise<boolean> {
  if (!webPushSupported() || Notification.permission !== "granted") return false;
  const reg = await registration();
  return !!(await reg?.pushManager.getSubscription());
}

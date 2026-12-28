// Web push do lembrete diário (#73), só no navegador. Usa o service worker que já existe
// (offline-assets-sw.js) e nunca pede permissão sozinho: só quando a pessoa ativa o lembrete.
import { Capacitor } from "@capacitor/core";
import { api } from "./api";
import { registerOfflineAssets } from "./offlineAssets";

/** No iPhone/iPad o web push só existe com o app instalado na tela inicial (iOS 16.4+). */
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
/** Sem chave configurada no servidor, o web não oferece nada. */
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

/** Pede a permissão do navegador, inscreve este aparelho e grava horário e dias na conta. */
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

/** Desliga neste aparelho: apaga a inscrição no servidor e no navegador. */
export async function disableWebDailyReminder(): Promise<void> {
  const reg = webPushSupported() ? await registration() : null;
  const subscription = await reg?.pushManager.getSubscription();
  await api.del("/push/subscribe", subscription ? { endpoint: subscription.endpoint } : {});
  await subscription?.unsubscribe().catch(() => false);
}

/** Este aparelho já está inscrito? */
export async function webDailyReminderActive(): Promise<boolean> {
  if (!webPushSupported() || Notification.permission !== "granted") return false;
  const reg = await registration();
  return !!(await reg?.pushManager.getSubscription());
}

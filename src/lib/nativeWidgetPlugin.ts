import { Capacitor, registerPlugin } from "@capacitor/core";
import type { WidgetSnapshot } from "./nativeWidgets";

export type WidgetPendingCompletion = { key: string; done: boolean; at: number };

interface WidgetPlugin {
  update(options: { snapshot: WidgetSnapshot }): Promise<void>;
  /** Checks made on the widget that the server has not confirmed yet, for this account only. */
  pending(options: { account: string }): Promise<{ items: WidgetPendingCompletion[] }>;
  acknowledge(options: { account: string; items: WidgetPendingCompletion[] }): Promise<void>;
  clear(): Promise<void>;
  /** Android only: notification permission read and asked without LocalNotifications. */
  notificationState(): Promise<{ display: "granted" | "prompt" | "denied" }>;
  requestNotifications(): Promise<{ display: "granted" | "prompt" | "denied" }>;
  openNotificationSettings(): Promise<{ opened: boolean }>;
}
const plugin = registerPlugin<WidgetPlugin>("EutimeaWidgets");
/** Android: the app's own plugin, not a Proxy inside a promise (see nativeNotificationsBridge). */
export const androidNotificationAccess = {
  state: () => plugin.notificationState(),
  request: () => plugin.requestNotifications(),
  openSettings: () => plugin.openNotificationSettings(),
};
let queue = Promise.resolve();
let owner: string | null = null;
let epoch = 0;
const enqueue = <T>(action: () => Promise<T>) => {
  const run = queue.catch(() => {}).then(action);
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
};

export function beginWidgetSession(account: string) {
  if (owner !== account) epoch++;
  owner = account;
}

export function publishWidgetSnapshot(snapshot: WidgetSnapshot): Promise<void> {
  if (!Capacitor.isNativePlatform() || owner !== snapshot.account) return Promise.resolve();
  const revision = epoch;
  return enqueue(async () => {
    if (revision === epoch && owner === snapshot.account) await plugin.update({ snapshot });
  });
}

export function pendingWidgetCompletions(account: string): Promise<WidgetPendingCompletion[]> {
  if (!Capacitor.isNativePlatform() || owner !== account) return Promise.resolve([]);
  return enqueue(async () => (await plugin.pending({ account })).items);
}

export function acknowledgeWidgetCompletions(account: string, items: WidgetPendingCompletion[]): Promise<void> {
  if (!Capacitor.isNativePlatform() || items.length === 0) return Promise.resolve();
  return enqueue(() => plugin.acknowledge({ account, items }));
}

/** Logout, account deletion or switching accounts: nothing from the old account may stay drawn.
 *  The epoch makes an already queued render from the old account a no-op. */
export function clearNativeWidgets(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return Promise.resolve();
  owner = null;
  epoch++;
  return enqueue(() => plugin.clear());
}

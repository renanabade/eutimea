import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { LocalNotificationSchema } from "@capacitor/local-notifications";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "./auth";
import { useCalendarAgenda } from "./agenda";
import { detectBrowserTimeZone } from "./region";
import { isoDate } from "@shared/occurrence";
import { androidNotificationAccess } from "./nativeWidgetPlugin";
import {
  IOS_CALENDAR_REMINDER_LIMIT,
  NATIVE_NOTIFICATIONS_CHANGED,
  NATIVE_REMINDER_PREFERENCE_CHANGED,
  getNativeReminderLead,
  planNativeReminders,
  readNativeReminderOpen,
  reconcileNativeReminders,
  type NativeReminder,
  type NativeReminderAdapter,
} from "./nativeNotifications";

export type NativeNotificationState = {
  permission: "unavailable" | "checking" | "prompt" | "granted" | "blocked" | "error";
  exact: boolean | null;
  error: string | null;
};

const initialState: NativeNotificationState = {
  permission: Capacitor.isNativePlatform() ? "checking" : "unavailable",
  exact: null,
  error: null,
};
let state = initialState;
const observers = new Set<() => void>();
const notify = () => {
  for (const observer of observers) observer();
};
function setState(next: NativeNotificationState) {
  state = next;
  notify();
  window.dispatchEvent(new Event(NATIVE_NOTIFICATIONS_CHANGED));
}
const subscribe = (observer: () => void) => {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
};
export function useNativeNotificationState(): NativeNotificationState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => initialState,
  );
}

type LocalNotificationsPlugin = (typeof import("@capacitor/local-notifications"))["LocalNotifications"];
// Capacitor plugins are Proxies that answer every property, `then` included: a promise resolved
// with one waits forever for a native "then". Keep the plugin inside a plain object.
let pluginPromise: Promise<{ plugin: LocalNotificationsPlugin }> | null = null;
function localPlugin(): Promise<{ plugin: LocalNotificationsPlugin }> {
  pluginPromise ??= import("@capacitor/local-notifications").then((module) => ({ plugin: module.LocalNotifications }));
  return pluginPromise;
}

/** Short, data-free reason for the settings screen ("check:…"), so a screenshot says what failed. */
function failure(step: string, error: unknown): string {
  const raw =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : error instanceof Error
        ? error.message
        : String(error);
  return `${step}:${raw.replace(/[^\w .-]/g, "").slice(0, 48)}`;
}

const isAndroid = () => Capacitor.getPlatform() === "android";

/** A native call that never answers must not leave the screen stuck on "checking" or a pressed button. */
function withTimeout<T>(call: Promise<T>, ms: number, step: string): Promise<T> {
  return Promise.race([
    call,
    new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error(`${step}_timeout`)), ms)),
  ]);
}
const CHECK_MS = 5_000;

export async function refreshNativeNotificationState(): Promise<NativeNotificationState> {
  if (!Capacitor.isNativePlatform()) return state;
  try {
    const { plugin } = await withTimeout(localPlugin(), CHECK_MS, "load");
    const permission = await withTimeout(plugin.checkPermissions(), CHECK_MS, "check");
    // On iOS checkPermissions already reads UNUserNotificationCenter authorizationStatus
    // (.authorized, .provisional, .ephemeral), whereas areEnabled() requires both .authorized and
    // notificationCenterSetting == .enabled (falsely reporting blocked when only banners/lock screen
    // are on). On Android, confirm the system switch via areEnabled().
    const enabled =
      permission.display === "granted"
        ? isAndroid()
          ? (await withTimeout(plugin.areEnabled(), CHECK_MS, "enabled")).value
          : true
        : false;
    let resolved: NativeNotificationState["permission"] = enabled
      ? "granted"
      : permission.display === "prompt"
        ? "prompt"
        : "blocked";
    // On some devices or shrunk builds LocalNotifications does not report "granted" after the
    // person allowed notifications. The app's own plugin reads the system directly.
    if (isAndroid() && resolved !== "granted") {
      try {
        const direct = (await withTimeout(androidNotificationAccess.state(), CHECK_MS, "state")).display;
        resolved = direct === "granted" ? "granted" : direct === "prompt" ? "prompt" : "blocked";
      } catch {
        /* keep the LocalNotifications answer */
      }
    }
    let exact: boolean | null = null;
    if (isAndroid() && resolved === "granted") {
      try {
        exact =
          (await withTimeout(plugin.checkExactNotificationSetting(), CHECK_MS, "exact")).exact_alarm === "granted";
      } catch {
        exact = false;
      }
    }
    setState({ permission: resolved, exact, error: null });
  } catch (error) {
    console.warn("[notifications]", failure("check", error));
    // Some Android devices fail inside LocalNotifications; the app's own plugin reads the same
    // permission, so the person can still allow notifications and the device reminders work.
    if (isAndroid()) {
      try {
        const { display } = await withTimeout(androidNotificationAccess.state(), CHECK_MS, "state");
        setState({
          permission: display === "granted" ? "granted" : display === "prompt" ? "prompt" : "blocked",
          exact: null,
          error: null,
        });
        return state;
      } catch (fallback) {
        setState({ permission: "error", exact: null, error: failure("check", fallback) });
        return state;
      }
    }
    setState({ permission: "error", exact: null, error: failure("check", error) });
  }
  return state;
}

/** Call only from a person's explicit contextual action. No background permission prompt. */
export async function requestNativeNotificationPermission(): Promise<NativeNotificationState> {
  const current = await refreshNativeNotificationState();
  // After a failed check, asking is still worth trying: it is the only way out on that device.
  if (current.permission !== "prompt" && current.permission !== "error") return current;
  try {
    if (isAndroid()) await androidRequestOrSettings();
    else await withTimeout((await localPlugin()).plugin.requestPermissions(), 120_000, "request");
    return refreshNativeNotificationState();
  } catch (error) {
    setState({ permission: "error", exact: null, error: failure("request", error) });
    return state;
  }
}

/** Android: the system dialog takes the focus from the app while it is open. If the request has not
 *  answered and the app still has the focus a few seconds later, no dialog came up: open the app's
 *  own notification page instead, where one switch turns notifications on. A person reading the
 *  dialog is never interrupted. */
async function androidRequestOrSettings(): Promise<void> {
  let settled = false;
  const request = androidNotificationAccess.request().finally(() => {
    settled = true;
  });
  const deadline = Date.now() + 120_000;
  await new Promise((resolve) => window.setTimeout(resolve, 3_000));
  while (!settled && Date.now() < deadline) {
    if (document.hasFocus()) {
      await openNativeNotificationSettings();
      return;
    }
    await Promise.race([request.catch(() => undefined), new Promise((resolve) => window.setTimeout(resolve, 1_000))]);
  }
  if (!settled) throw new Error("request_timeout");
  await request;
}

/** Right after the person saves something that has a time: the moment the ask makes sense. Without
 *  it Android 13+ never grants the permission and no reminder is ever scheduled. Asks only while
 *  the system still can ("prompt"); granted or blocked stay silent. */
export function askForRemindersAfterTimedSave(): void {
  if (Capacitor.isNativePlatform()) void requestNativeNotificationPermission();
}

/** Android opens the app's own notification page; iOS the app's settings. */
export async function openNativeNotificationSettings(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    if (isAndroid()) return (await withTimeout(androidNotificationAccess.openSettings(), CHECK_MS, "settings")).opened;
    const { AppLauncher } = await import("@capacitor/app-launcher");
    const { completed } = await AppLauncher.openUrl({ url: "app-settings:" });
    return completed;
  } catch {
    return false;
  }
}

const nativeAdapter: NativeReminderAdapter = {
  getPending: async () => {
    const result = await (await localPlugin()).plugin.getPending();
    return result.notifications as NativeReminder[];
  },
  cancel: async (ids) => {
    await (await localPlugin()).plugin.cancel({ notifications: ids.map((id) => ({ id })) });
  },
  schedule: async (items) => {
    const exact = state.exact === true;
    const notifications: LocalNotificationSchema[] = items.map((item) => ({
      ...item,
      schedule: { at: item.schedule.at, allowWhileIdle: true },
      isExactNotification: exact,
      isExactMandatory: false,
    }));
    await (await localPlugin()).plugin.schedule({ notifications });
  },
};

let reconciliation = Promise.resolve();
let schedulingSuspended = false;
function enqueue(desired: NativeReminder[]) {
  if (schedulingSuspended && desired.length > 0) return Promise.resolve();
  reconciliation = reconciliation.catch(() => {}).then(() => reconcileNativeReminders(nativeAdapter, desired));
  return reconciliation;
}

/** Called by the logout/account deletion domain operation before the authenticated shell unmounts. */
export async function cancelNativeRemindersOnSignOut(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  schedulingSuspended = true;
  reconciliation = reconciliation
    .catch(() => {})
    .then(async () => {
      const { plugin } = await localPlugin();
      await plugin.cancelAll();
      await plugin.removeAllDeliveredNotifications();
    });
  await reconciliation;
}

function purgeOtherAccounts(accountId: string | null) {
  reconciliation = reconciliation
    .catch(() => {})
    .then(async () => {
      const pending = await nativeAdapter.getPending();
      const other = pending.filter((item) => item.extra?.eutimeaReminder === 1 && item.extra.accountId !== accountId);
      if (other.length) await nativeAdapter.cancel(other.map((item) => item.id));
    });
  return reconciliation;
}

type OpenEvent = { eventId: string; occurrenceDate: string };
let pendingOpen: ReturnType<typeof readNativeReminderOpen> = null;
const reportScheduleError = (error: unknown) => setState({ ...state, error: failure("schedule", error) });

function AccountReminders({ accountId }: { accountId: string }) {
  const { t, i18n } = useTranslation();
  const [day, setDay] = useState(() => isoDate(new Date()));
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const rollDay = () => setDay(isoDate(new Date()));
    const interval = window.setInterval(rollDay, 60_000);
    window.addEventListener("focus", rollDay);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", rollDay);
    };
  }, []);
  useEffect(() => {
    const changed = () => setRevision((value) => value + 1);
    window.addEventListener(NATIVE_REMINDER_PREFERENCE_CHANGED, changed);
    return () => window.removeEventListener(NATIVE_REMINDER_PREFERENCE_CHANGED, changed);
  }, []);
  const { from, to } = useMemo(() => {
    const start = new Date(`${day}T12:00:00`);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 60, 12);
    return { from: isoDate(start), to: isoDate(end) };
  }, [day]);
  const agenda = useCalendarAgenda([], from, to, detectBrowserTimeZone());
  useEffect(() => {
    if (!agenda.isSuccess || !agenda.data) return;
    // The title goes directly to native pending notifications, never to browser storage or logs.
    const desired = planNativeReminders(
      agenda.data,
      accountId,
      new Date(),
      Capacitor.getPlatform() === "ios" ? IOS_CALENDAR_REMINDER_LIMIT : undefined,
      {
        timed: (minutes) => t(minutes === 0 ? "notifications.nowBody" : "notifications.timedBody", { minutes }),
        allDay: t("notifications.allDayBody"),
      },
      (eventId) => getNativeReminderLead(accountId, eventId),
    );
    void enqueue(desired).catch(reportScheduleError);
  }, [agenda.data, agenda.isSuccess, accountId, revision, i18n.language, t]);
  return null;
}

/** Mount once in the authenticated shell. The caller navigates to /calendar and opens the event. */
export function NativeNotificationsBridge({ onOpenEvent }: { onOpenEvent: (event: OpenEvent) => void }) {
  const { data: user } = useAuth();
  const notificationState = useNativeNotificationState();
  const [ready, setReady] = useState(!schedulingSuspended);
  useEffect(() => {
    schedulingSuspended = false;
    setReady(true);
  }, []);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void refreshNativeNotificationState();
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshNativeNotificationState();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    let handle: { remove(): Promise<void> } | null = null;
    void localPlugin()
      .then(({ plugin }) =>
        plugin.addListener("localNotificationActionPerformed", (action) => {
          const target = readNativeReminderOpen(action.notification.extra);
          if (target) pendingOpen = target;
          if (target && target.accountId === user?.id) {
            pendingOpen = null;
            onOpenEvent({ eventId: target.eventId, occurrenceDate: target.occurrenceDate });
          }
        }),
      )
      .then((listener) => {
        if (active) handle = listener;
        else void listener.remove();
      });
    return () => {
      active = false;
      void handle?.remove();
    };
  }, [user?.id, onOpenEvent]);

  useEffect(() => {
    if (pendingOpen && pendingOpen.accountId === user?.id) {
      const target = pendingOpen;
      pendingOpen = null;
      onOpenEvent({ eventId: target.eventId, occurrenceDate: target.occurrenceDate });
    }
  }, [user?.id, onOpenEvent]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void purgeOtherAccounts(user?.id ?? null).catch(reportScheduleError);
    if (notificationState.permission === "blocked") void enqueue([]).catch(reportScheduleError);
  }, [user?.id, notificationState.permission]);

  return ready && user?.id && notificationState.permission === "granted" ? (
    <AccountReminders key={user.id} accountId={user.id} />
  ) : null;
}

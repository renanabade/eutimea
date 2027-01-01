// Daily reminder offered after the FIRST habit (#73). A card on the screen itself, never in onboarding or as a
// block: "Not now" ends the question, and the option remains in Settings. Accepting turns on only the daily
// reminder (the habit's "Remind at"), no check-ins or summary.
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "@/lib/auth";
import { useSources, useUpdateItem } from "@/lib/sources";
import { enableDailyReminderOnly } from "@/lib/nativeNotifyPrefs";
import { requestNativeNotificationPermission } from "@/lib/nativeNotificationsBridge";
import { recordProductMetric } from "@/lib/productMetrics";
import { enableWebDailyReminder, webPushKey, webPushSupported } from "@/lib/webPush";
import styles from "./ReminderOffer.module.css";

const answeredKey = (account: string) => `eut:reminder-offer:${account}`;
function answered(account: string): boolean {
  try {
    return localStorage.getItem(answeredKey(account)) !== null;
  } catch {
    return true;
  }
}
const ANSWERED = "eut:reminder-offer-answered";
function answer(account: string, value: "on" | "later") {
  try {
    localStorage.setItem(answeredKey(account), value);
  } catch {
    /* storage blocked */
  }
  window.dispatchEvent(new Event(ANSWERED));
}

function useFirstHabit() {
  const sources = useSources().data ?? [];
  const habits = sources
    .filter((s) => s.type === "rhythm")
    .flatMap((s) =>
      s.items.filter((item) => item.kind !== "anchor" && !item.hidden).map((item) => ({ source: s, item })),
    );
  return habits.length === 1 ? habits[0]! : null;
}

/**
 * The reminder offer is on screen (or about to be): whoever invites after it waits for the answer. In Today only
 * one invitation appears at a time.
 */
export function useReminderOfferOpen(): boolean {
  const { data: user } = useAuth();
  const first = useFirstHabit();
  const done = useSyncExternalStore(
    (notify) => {
      window.addEventListener(ANSWERED, notify);
      return () => window.removeEventListener(ANSWERED, notify);
    },
    () => !user || answered(user.id),
  );
  return !!user && !!first && !done && typeof first.item.payload.remind !== "string";
}

/** The habit's days in the server format: empty list = every day. */
export function habitDays(raw: unknown): number[] {
  const days = Array.isArray(raw)
    ? raw.map(Number)
    : raw === null || raw === undefined || raw === ""
      ? []
      : [Number(raw)];
  const valid = [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  return valid.length === 7 ? [] : valid;
}

/** Shows the offer only when the account has exactly one habit and it has no reminder yet. */
export function ReminderOffer() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const first = useFirstHabit();
  const [time, setTime] = useState("20:00");
  const [state, setState] = useState<"ask" | "busy" | "on" | "saved" | "blocked" | "failed" | "closed">(() =>
    user && answered(user.id) ? "closed" : "ask",
  );
  const updateItem = useUpdateItem(first?.source.id ?? "");
  const native = Capacitor.isNativePlatform();
  // The offer appears whenever there is a single habit with no time. In a browser without push (or without
  // permission), the time is saved on the habit and the screen says where to turn the notification on: it never
  // disappears silently.
  if (!user || !first || state === "closed") return null;
  if (typeof first.item.payload.remind === "string" && state !== "on" && state !== "saved" && state !== "blocked")
    return null;

  const enable = async () => {
    setState("busy");
    try {
      await updateItem.mutateAsync({ itemId: first.item.id, payload: { ...first.item.payload, remind: time } });
      answer(user.id, "on");
      void recordProductMetric("reminder_opt_in");
      if (native) {
        enableDailyReminderOnly(user.id);
        // "Turned on" only after permission: without it the system does not deliver the notification, and the
        // screen must not claim otherwise. The time is saved and the sentence says where to allow it.
        const permission = await requestNativeNotificationPermission().catch(() => null);
        setState(permission?.permission === "granted" ? "on" : "blocked");
      } else {
        const ready = webPushSupported() && !!(await webPushKey().catch(() => null));
        const result = ready
          ? await enableWebDailyReminder(time, habitDays(first.item.payload.dow)).catch(() => "blocked" as const)
          : "blocked";
        setState(result === "on" ? "on" : "saved");
      }
    } catch {
      setState("failed");
    }
  };

  return (
    <section className={styles.offer} data-reminder-offer="" aria-live="polite">
      {state === "on" ? (
        <p>{t("reminderOffer.done", { time })}</p>
      ) : state === "saved" ? (
        <p>{t("reminderOffer.saved", { time })}</p>
      ) : state === "blocked" ? (
        <p>{t("reminderOffer.savedDevice", { time })}</p>
      ) : (
        <>
          <p className={styles.title}>{t("reminderOffer.title", { habit: first.item.title })}</p>
          <div className={styles.row}>
            <label className={styles.time}>
              <span>{t("reminderOffer.time")}</span>
              <input
                type="time"
                step={900}
                value={time}
                onChange={(e) => {
                  if (/^\d{2}:\d{2}$/.test(e.target.value)) setTime(e.target.value);
                }}
              />
            </label>
            <button type="button" className="eut-btn-solid" disabled={state === "busy"} onClick={() => void enable()}>
              {state === "busy" ? t("common.loading") : t("reminderOffer.enable")}
            </button>
            <button
              type="button"
              className="eut-btn-outline"
              disabled={state === "busy"}
              onClick={() => {
                answer(user.id, "later");
                setState("closed");
              }}
            >
              {t("reminderOffer.notNow")}
            </button>
          </div>
          {/* A failed save does not silently return to the question: it says what happened and the same button
             retries. */}
          {state === "failed" && (
            <p className={styles.error} role="alert">
              {t("reminderOffer.failed")}
            </p>
          )}
        </>
      )}
    </section>
  );
}

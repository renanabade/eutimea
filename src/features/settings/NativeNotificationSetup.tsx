import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isNativeApp } from "@/lib/native";
import { useAuth } from "@/lib/auth";
import type { AgendaOccurrence } from "@shared/types";
import { getNativeReminderLead, NATIVE_LEAD_OPTIONS, setNativeReminderLead } from "@/lib/nativeNotifications";
import {
  openNativeNotificationSettings,
  refreshNativeNotificationState,
  requestNativeNotificationPermission,
  useNativeNotificationState,
} from "@/lib/nativeNotificationsBridge";
import {
  CHECKIN_PERIODS,
  CHECKIN_SUGGESTIONS,
  getNotifyPrefs,
  setNotifyPrefs,
  type NotifyPrefs,
} from "@/lib/nativeNotifyPrefs";
import styles from "./native-notification-setup.module.css";

/** Use in Configurar and Ajustes; it is intentionally absent on the web. */
export function NativeNotificationSetup() {
  const { t } = useTranslation();
  const { permission, exact, error } = useNativeNotificationState();
  const [busy, setBusy] = useState(false);
  const [settingsFailed, setSettingsFailed] = useState(false);
  useEffect(() => {
    if (isNativeApp()) void refreshNativeNotificationState();
  }, []);
  if (!isNativeApp()) return null;

  const request = async () => {
    setBusy(true);
    try {
      await requestNativeNotificationPermission();
    } finally {
      setBusy(false);
    }
  };
  const openSettings = async () => {
    setBusy(true);
    try {
      setSettingsFailed(!(await openNativeNotificationSettings()));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.panel}>
      <div className={styles.copy}>
        <strong>{t("notifications.title")}</strong>
        <p>{t("notifications.explain")}</p>
      </div>
      <div className={styles.status} role="status" aria-live="polite">
        {t(`notifications.status.${permission}`)}
        {permission === "granted" && exact === false && <span> · {t("notifications.inexact")}</span>}
      </div>
      {(permission === "prompt" || permission === "error") && (
        <button type="button" className="eut-btn-solid" disabled={busy} onClick={() => void request()}>
          {t("notifications.allow")}
        </button>
      )}
      {(permission === "blocked" || permission === "error") && (
        <button type="button" className="eut-btn-outline" disabled={busy} onClick={() => void openSettings()}>
          {t("notifications.openSettings")}
        </button>
      )}
      {(error || settingsFailed) && (
        <p className={styles.error} role="alert">
          {t(settingsFailed ? "notifications.settingsError" : "notifications.error")}
          {/* Short code of what failed (no personal data): a reporter's screenshot already tells the cause. */}
          {!settingsFailed && error && <small className={styles.errorCode}>{error}</small>}
        </p>
      )}
      {permission === "granted" && <NotifyChoices />}
    </div>
  );
}

/** What this device may announce: rhythm and task reminders, the day summary, the Rhythm check-ins, notices after days away. */
function NotifyChoices() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const [prefs, setPrefs] = useState<NotifyPrefs>(() => (user ? getNotifyPrefs(user.id) : getNotifyPrefs("")));
  useEffect(() => {
    if (user) setPrefs(getNotifyPrefs(user.id));
  }, [user?.id]);
  if (!user) return null;
  const update = (next: NotifyPrefs) => {
    setPrefs(next);
    setNotifyPrefs(user.id, next);
  };
  return (
    <fieldset className={styles.choices}>
      <legend>{t("notifications.choices")}</legend>
      <label className={styles.choice}>
        <input
          type="checkbox"
          checked={prefs.rhythm}
          onChange={(e) => update({ ...prefs, rhythm: e.target.checked })}
        />
        <span>
          {t("notifications.rhythm")}
          <small>{t("notifications.rhythmHint")}</small>
        </span>
      </label>
      <label className={styles.choice}>
        <input type="checkbox" checked={prefs.tasks} onChange={(e) => update({ ...prefs, tasks: e.target.checked })} />
        <span>
          {t("notifications.tasks")}
          <small>{t("notifications.tasksHint")}</small>
        </span>
      </label>
      <label className={styles.choice}>
        <input
          type="checkbox"
          checked={prefs.summary !== null}
          onChange={(e) => update({ ...prefs, summary: e.target.checked ? "08:00" : null })}
        />
        <span>
          {t("notifications.summary")}
          <small>{t("notifications.summaryHint")}</small>
        </span>
      </label>
      {prefs.summary !== null && (
        <label className={styles.choiceTime}>
          <span>{t("notifications.summaryAt")}</span>
          <input
            type="time"
            value={prefs.summary}
            onChange={(e) => {
              if (/^\d{2}:\d{2}$/.test(e.target.value)) update({ ...prefs, summary: e.target.value });
            }}
          />
        </label>
      )}
      {CHECKIN_PERIODS.map((period) => {
        const time = prefs.checkins[period];
        const setTime = (value: string | null) =>
          update({ ...prefs, checkins: { ...prefs.checkins, [period]: value } });
        return (
          <div key={period}>
            <label className={styles.choice}>
              <input
                type="checkbox"
                checked={time !== null}
                onChange={(e) => setTime(e.target.checked ? CHECKIN_SUGGESTIONS[period] : null)}
              />
              <span>
                {t(`notifications.checkin.${period}`)}
                <small>{t(`notifications.checkinHint.${period}`)}</small>
              </span>
            </label>
            {time !== null && (
              <label className={styles.choiceTime}>
                <span>{t("notifications.summaryAt")}</span>
                <input
                  type="time"
                  value={time}
                  onChange={(e) => {
                    if (/^\d{2}:\d{2}$/.test(e.target.value)) setTime(e.target.value);
                  }}
                />
              </label>
            )}
          </div>
        );
      })}
      <label className={styles.choice}>
        <input
          type="checkbox"
          checked={prefs.complete}
          onChange={(e) => update({ ...prefs, complete: e.target.checked })}
        />
        <span>
          {t("notifications.complete")}
          <small>{t("notifications.completeHint")}</small>
        </span>
      </label>
      <label className={styles.choice}>
        <input type="checkbox" checked={prefs.away} onChange={(e) => update({ ...prefs, away: e.target.checked })} />
        <span>
          {t("notifications.away")}
          <small>{t("notifications.awayHint")}</small>
        </span>
      </label>
    </fieldset>
  );
}

/** Optional event details control for local device notifications. */
export function NativeEventReminderControl({ occurrence }: { occurrence: AgendaOccurrence }) {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const [lead, setLead] = useState(() => (user ? getNativeReminderLead(user.id, occurrence.event_id) : 10));
  useEffect(() => {
    setLead(user ? getNativeReminderLead(user.id, occurrence.event_id) : 10);
  }, [user?.id, occurrence.event_id]);
  if (!isNativeApp() || !user) return null;
  if (occurrence.all_day || !occurrence.start_time)
    return <p className={styles.eventNote}>{t("notifications.allDayEventHint")}</p>;
  return (
    <label className={styles.eventControl}>
      <span>{t("notifications.eventLeadLabel")}</span>
      <select
        value={lead}
        onChange={(event) => {
          const minutes = Number(event.target.value);
          setNativeReminderLead(user.id, occurrence.event_id, minutes);
          setLead(minutes);
        }}
      >
        {NATIVE_LEAD_OPTIONS.map((minutes) => (
          <option key={minutes} value={minutes}>
            {t(`notifications.lead.${minutes}`)}
          </option>
        ))}
      </select>
      <small>{t("notifications.eventDeviceHint")}</small>
    </label>
  );
}

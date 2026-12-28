// Device notification preferences, per account, on this device only (like the event reminder
// leads in nativeNotifications.ts). The native side reads them from the widget snapshot.

export type NotifyPrefs = {
  /** Rhythm reminders at the "Lembrar às" time of each practice. */
  rhythm: boolean;
  /** Tasks with a time, at that time on their day. */
  tasks: boolean;
  /** "HH:MM" for the day summary, or null when it is off. */
  summary: string | null;
  /** Gentle notices after 2, 5, 10 and 21 days without opening the app; then they stop. */
  away: boolean;
  /** "HH:MM" per period for the Rhythm check-in, or null when that one is off. */
  checkins: Record<CheckinPeriod, string | null>;
  /** One note when every practice of the day is marked. Off unless chosen. */
  complete: boolean;
  /** Bills and card statements, at 9h on the day they are due (Financeiro). */
  bills: boolean;
  /** Exams and deliveries, at 19h the evening before (Estudos). */
  study: boolean;
};

export type CheckinPeriod = "manha" | "tarde" | "noite";
export const CHECKIN_PERIODS: CheckinPeriod[] = ["manha", "tarde", "noite"];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const NOTIFY_PREFS_CHANGED = "eut:notify-prefs-changed";
/** Notifications only on request (#73): the per-item kinds stay on, since they only fire for an
 *  item the person gave a time or a due date; summary, check-ins and away start off. */
export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  rhythm: true,
  tasks: true,
  summary: null,
  away: false,
  checkins: { manha: null, tarde: null, noite: null },
  complete: false,
  bills: false,
  study: false,
};
/** What a device received before #73. Kept for people who already had notifications on. */
export const LEGACY_NOTIFY_PREFS: NotifyPrefs = {
  rhythm: true,
  tasks: true,
  summary: "08:00",
  away: true,
  checkins: { manha: "09:00", tarde: "14:00", noite: "19:00" },
  complete: false,
  bills: true,
  study: true,
};
/** Suggested times when the person turns a check-in on in Settings. */
export const CHECKIN_SUGGESTIONS: Record<CheckinPeriod, string> = LEGACY_NOTIFY_PREFS.checkins as Record<
  CheckinPeriod,
  string
>;
const key = (account: string) => `eut:notify-prefs:${account}`;
const versionKey = (account: string) => `eut:notify-prefs-v:${account}`;

/** Until the one-time migration runs, an account keeps the old defaults: nothing changes for a
 *  device that already shows notifications before we know whether it has permission. */
function migrated(account: string): boolean {
  try {
    return localStorage.getItem(versionKey(account)) === "2";
  } catch {
    return true;
  }
}

export function getNotifyPrefs(account: string): NotifyPrefs {
  const base = migrated(account) ? DEFAULT_NOTIFY_PREFS : LEGACY_NOTIFY_PREFS;
  try {
    const raw = JSON.parse(localStorage.getItem(key(account)) ?? "null") as Partial<NotifyPrefs> | null;
    if (!raw || typeof raw !== "object") return base;
    return {
      rhythm: typeof raw.rhythm === "boolean" ? raw.rhythm : base.rhythm,
      tasks: typeof raw.tasks === "boolean" ? raw.tasks : base.tasks,
      summary:
        raw.summary === null
          ? null
          : typeof raw.summary === "string" && /^\d{2}:\d{2}$/.test(raw.summary)
            ? raw.summary
            : base.summary,
      away: typeof raw.away === "boolean" ? raw.away : base.away,
      checkins: Object.fromEntries(
        CHECKIN_PERIODS.map((period) => {
          const value = raw.checkins && typeof raw.checkins === "object" ? raw.checkins[period] : undefined;
          return [
            period,
            value === null ? null : typeof value === "string" && HHMM.test(value) ? value : base.checkins[period],
          ];
        }),
      ) as NotifyPrefs["checkins"],
      complete: typeof raw.complete === "boolean" ? raw.complete : base.complete,
      bills: typeof raw.bills === "boolean" ? raw.bills : base.bills,
      study: typeof raw.study === "boolean" ? raw.study : base.study,
    };
  } catch {
    return base;
  }
}

/** Runs once per account and device. With permission already granted, the old defaults are
 *  written down explicitly, so whoever receives check-ins, the summary or away notices keeps
 *  receiving them. Everyone else moves to notifications on request. */
export function migrateNotifyPrefs(account: string, permissionGranted: boolean): void {
  if (migrated(account)) return;
  try {
    if (permissionGranted) localStorage.setItem(key(account), JSON.stringify(getNotifyPrefs(account)));
    localStorage.setItem(versionKey(account), "2");
  } catch {
    return;
  }
  window.dispatchEvent(new Event(NOTIFY_PREFS_CHANGED));
}

/** The reminder offer turns on one thing: the daily Rhythm reminder. Choices the person already
 *  saved stay as they are. */
export function enableDailyReminderOnly(account: string): void {
  let saved = false;
  try {
    saved = localStorage.getItem(key(account)) !== null;
  } catch {
    /* storage blocked */
  }
  const current = saved ? getNotifyPrefs(account) : DEFAULT_NOTIFY_PREFS;
  try {
    localStorage.setItem(versionKey(account), "2");
  } catch {
    /* storage blocked */
  }
  setNotifyPrefs(account, { ...current, rhythm: true });
}

export function setNotifyPrefs(account: string, prefs: NotifyPrefs): void {
  try {
    localStorage.setItem(key(account), JSON.stringify(prefs));
  } catch {
    /* storage blocked: keep defaults */
  }
  window.dispatchEvent(new Event(NOTIFY_PREFS_CHANGED));
}

export function clearNotifyPrefs(account: string): void {
  try {
    localStorage.removeItem(key(account));
  } catch {
    /* nothing stored */
  }
}

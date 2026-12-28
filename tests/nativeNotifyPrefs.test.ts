import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFY_PREFS,
  LEGACY_NOTIFY_PREFS,
  enableDailyReminderOnly,
  getNotifyPrefs,
  migrateNotifyPrefs,
  setNotifyPrefs,
} from "../src/lib/nativeNotifyPrefs";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    window: { dispatchEvent: () => true },
  });
});

describe("notifications only on request (#73)", () => {
  it("a new account without permission falls into the new default: only per-item reminders, no digest, check-ins, inactivity or retired tools", () => {
    migrateNotifyPrefs("a", false);
    expect(getNotifyPrefs("a")).toEqual(DEFAULT_NOTIFY_PREFS);
    expect(DEFAULT_NOTIFY_PREFS).toMatchObject({
      summary: null,
      away: false,
      checkins: { manha: null, tarde: null, noite: null },
      rhythm: true,
      bills: false,
      study: false,
    });
  });

  it("whoever already had permission keeps receiving what they received, including fields that were missing", () => {
    store.set("eut:notify-prefs:b", JSON.stringify({ rhythm: false }));
    migrateNotifyPrefs("b", true);
    expect(getNotifyPrefs("b")).toEqual({ ...LEGACY_NOTIFY_PREFS, rhythm: false });
    // With nothing saved and with permission: writes the old default out in full.
    migrateNotifyPrefs("c", true);
    expect(JSON.parse(store.get("eut:notify-prefs:c")!)).toEqual(LEGACY_NOTIFY_PREFS);
    // Runs only once: after that the person's choice stands.
    setNotifyPrefs("c", { ...LEGACY_NOTIFY_PREFS, away: false });
    migrateNotifyPrefs("c", true);
    expect(getNotifyPrefs("c").away).toBe(false);
  });

  it("accepting the offer turns on only the daily reminder and does not touch what the person already chose", () => {
    enableDailyReminderOnly("d");
    expect(getNotifyPrefs("d")).toEqual({ ...DEFAULT_NOTIFY_PREFS, rhythm: true });
    setNotifyPrefs("e", { ...LEGACY_NOTIFY_PREFS, rhythm: false });
    enableDailyReminderOnly("e");
    expect(getNotifyPrefs("e")).toEqual({ ...LEGACY_NOTIFY_PREFS, rhythm: true });
  });
});

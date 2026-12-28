import { describe, expect, it } from "vitest";
import type { AgendaOccurrence } from "../shared/types";
import {
  planNativeReminders,
  reconcileNativeReminders,
  type NativeReminderAdapter,
} from "../src/lib/nativeNotifications";

const base: AgendaOccurrence = {
  event_id: "event-1",
  series_id: "event-1",
  source_id: "calendar-1",
  date: "2026-10-25",
  title: "Consulta",
  location: null,
  task_source_id: null,
  start_time: "09:00",
  end_time: "10:00",
  time_zone: "America/Sao_Paulo",
  all_day: false,
  tone: null,
  modified: false,
  source_key: "key",
  recurrence: null,
  remind_days: null,
};

function fakeAdapter(): NativeReminderAdapter & {
  pending: ReturnType<typeof planNativeReminders>;
  operations: string[];
} {
  const pending: ReturnType<typeof planNativeReminders> = [];
  const operations: string[] = [];
  return {
    pending,
    operations,
    getPending: async () => [...pending],
    cancel: async (ids) => {
      operations.push(`cancel:${ids.join(",")}`);
      for (const id of ids) {
        const index = pending.findIndex((item) => item.id === id);
        if (index >= 0) pending.splice(index, 1);
      }
    },
    schedule: async (items) => {
      operations.push(`schedule:${items.map((item) => item.id).join(",")}`);
      pending.push(...items);
    },
  };
}

describe("native reminder planning", () => {
  it("schedules a zoned event ten minutes before its start, independent of viewer projection", () => {
    const [reminder] = planNativeReminders(
      [{ ...base, viewer_date: "2026-10-24", viewer_start_time: "17:00" }],
      "account-a",
      new Date("2026-10-01T00:00:00Z"),
    );
    expect(reminder?.schedule.at.toISOString()).toBe("2026-10-25T11:50:00.000Z");
    expect(reminder?.extra).toMatchObject({ accountId: "account-a", eventId: "event-1", occurrenceDate: "2026-10-25" });
  });

  it("uses 8am device time for all-day events and skips elapsed reminders", () => {
    const allDay = { ...base, all_day: true, start_time: null };
    const [reminder] = planNativeReminders([allDay], "account-a", new Date("2026-10-01T00:00:00Z"));
    expect(reminder?.schedule.at.getHours()).toBe(8);
    expect(reminder?.schedule.at.getDate()).toBe(25);
    expect(planNativeReminders([allDay], "account-a", new Date("2026-10-26T00:00:00Z"))).toEqual([]);
  });

  it("deduplicates the same canonical occurrence and bounds the pending window", () => {
    const occurrences = Array.from({ length: 70 }, (_, n) => ({
      ...base,
      date: `2026-10-${String(n + 1).padStart(2, "0")}`,
    }));
    const valid = occurrences.filter((item) => Number(item.date.slice(-2)) <= 31);
    const planned = planNativeReminders([...valid, valid[0]!], "account-a", new Date("2026-09-01T00:00:00Z"), 10);
    expect(planned).toHaveLength(10);
    expect(new Set(planned.map((item) => item.id)).size).toBe(10);
  });

  it("uses each recurrence date across daylight saving changes and applies a local lead override", () => {
    const winter = { ...base, date: "2026-03-01", time_zone: "America/New_York" };
    const summer = { ...base, date: "2026-07-01", time_zone: "America/New_York" };
    const [first, second] = planNativeReminders(
      [summer, winter],
      "account-a",
      new Date("2026-01-01T00:00:00Z"),
      60,
      { timed: (minutes) => `${minutes} minutes`, allDay: "Today" },
      () => 30,
    );
    expect(first?.schedule.at.toISOString()).toBe("2026-03-01T13:30:00.000Z");
    expect(second?.schedule.at.toISOString()).toBe("2026-07-01T12:30:00.000Z");
    expect(first?.body).toBe("30 minutes");
  });
});

describe("native reminder reconciliation", () => {
  it("reuses matching pending reminders, replaces edits, and cancels deleted occurrences and prior accounts", async () => {
    const adapter = fakeAdapter();
    const now = new Date("2026-10-01T00:00:00Z");
    const initial = planNativeReminders([base], "account-a", now);
    await reconcileNativeReminders(adapter, initial);
    await reconcileNativeReminders(adapter, initial);
    expect(adapter.operations).toHaveLength(1);
    const changed = planNativeReminders([{ ...base, start_time: "10:00" }], "account-a", now);
    await reconcileNativeReminders(adapter, changed);
    expect(adapter.pending[0]?.schedule.at.toISOString()).toBe("2026-10-25T12:50:00.000Z");
    await reconcileNativeReminders(adapter, []);
    expect(adapter.pending).toHaveLength(0);
    expect(adapter.operations.filter((item) => item.startsWith("cancel"))).toHaveLength(2);
  });

  it("removes a prior account's reminder before scheduling for a different account", async () => {
    const adapter = fakeAdapter();
    const now = new Date("2026-10-01T00:00:00Z");
    await reconcileNativeReminders(adapter, planNativeReminders([base], "account-a", now));
    await reconcileNativeReminders(adapter, planNativeReminders([base], "account-b", now));
    expect(adapter.pending).toHaveLength(1);
    expect(adapter.pending[0]?.extra.accountId).toBe("account-b");
  });
});

import { describe, expect, it } from "vitest";
import {
  calculateStatistics,
  localDay,
  periodBounds,
  previousAnchor,
  statisticsPreview,
  type CompletionState,
  type RhythmEvent,
  type RhythmSourceEvent,
} from "../shared/statistics";

const at = (date: string, time = "12:00:00") => `${date}T${time}Z`;

describe("the Statistics week follows the account's week start", () => {
  it("Sunday or Monday, with the same rule as the Calendar", () => {
    expect(periodBounds("week", "2026-10-28", 0)).toMatchObject({ start: "2026-10-25", end: "2026-10-31" });
    expect(periodBounds("week", "2026-10-28", 1)).toMatchObject({ start: "2026-10-26", end: "2026-11-01" });
    expect(periodBounds("week", "2026-10-28")).toMatchObject({ start: "2026-10-26" });
    expect(previousAnchor("week", "2026-10-28", 0)).toBe("2026-10-18");
  });
});
const item = (id: number, date: string, dow: string, active = 1, itemId = "habit"): RhythmEvent => ({
  id,
  source_id: "r",
  item_id: itemId,
  dow_json: dow,
  active,
  recorded_at: at(date),
});
const source: RhythmSourceEvent = { id: 1, source_id: "r", active: 1, recorded_at: at("2026-09-01") };
const completion = (
  source_key: string,
  source_type: string,
  day: string,
  active = 1,
  time?: string,
): CompletionState => ({
  source_key,
  source_id: source_type === "rhythm" ? "r" : "t",
  source_type,
  scope_key: null,
  completed_at: at(day, time),
  active,
});
/** Rhythm occurrence key: week (Monday) + weekday (0 = Sunday). */
const rhythmKey = (monday: string, dow: number, itemId = "habit") => `r|week-${monday}-dow-${dow}|${itemId}`;

describe("personal statistics calculations", () => {
  it("plans a day whose schedule changed with the end-of-day schedule and flags it", () => {
    const result = calculateStatistics({
      period: "week",
      anchor: "2026-09-17",
      today: "2026-09-20",
      timeZone: "UTC",
      coverageStartedAt: at("2026-09-01"),
      sourceEvents: [source],
      itemEvents: [item(1, "2026-09-01", "[1,3]"), item(2, "2026-09-16", "[1,4]")],
      completions: [
        completion(rhythmKey("2026-09-14", 1), "rhythm", "2026-09-14"),
        completion("t|task|task", "tasks", "2026-09-14"),
      ],
    });
    expect(result.days.find((day) => day.date === "2026-09-16")).toMatchObject({
      coverage: "schedule_changed",
      planned: 0,
    });
    expect(result.days.find((day) => day.date === "2026-09-14")).toMatchObject({
      coverage: "covered",
      planned: 1,
      performed: 1,
      tasks: 1,
    });
    expect(result.days.find((day) => day.date === "2026-09-17")).toMatchObject({ planned: 1, performed: 0 });
    expect(result.planned).toBe(2);
    expect(result.habits).toMatchObject([{ item_id: "habit", planned: 2, performed: 1, done: 1 }]);
    expect(result.active_days).toBe(1);
  });

  it("counts every recorded completion, before coverage too, without inventing a plan", () => {
    const result = calculateStatistics({
      period: "month",
      anchor: "2026-09-20",
      today: "2026-09-20",
      timeZone: "UTC",
      coverageStartedAt: at("2026-09-18"),
      sourceEvents: [source],
      itemEvents: [item(1, "2026-09-18", "[1]")],
      completions: [
        completion("t|old|task", "tasks", "2026-09-10"),
        completion(rhythmKey("2026-09-07", 2), "rhythm", "2026-09-08"),
        completion("t|gone|task", "tasks", "2026-09-20", 0),
      ],
    });
    expect(result.days.find((day) => day.date === "2026-09-10")).toMatchObject({
      coverage: "before_tracking",
      planned: null,
      tasks: 1,
    });
    expect(result.days.find((day) => day.date === "2026-09-08")).toMatchObject({ planned: null, performed: 1 });
    // The Rhythm rate only divides what was done on days with something expected: the practice from before the
    // record is left out.
    expect(result).toMatchObject({ performed: 1, performed_planned: 0 });
    expect(result.tasks).toBe(1);
    expect(result.completions).toBe(2);
    expect(result.habits).toMatchObject([{ item_id: "habit", planned: 0, done: 1 }]);
    expect(result.history).toMatchObject({ since: "2026-09-08", completions: 2, active_days: 2, rhythm_done: 1 });
  });

  it("counts a finished workout session once and ignores its marked sets", () => {
    const completions = [
      completion("t|2026-09-15|legs:squat:s0", "workout", "2026-09-15"),
      completion("t|2026-09-15|legs:squat:s1", "workout", "2026-09-15"),
      completion("t|2026-09-16|legs:squat:s0", "workout", "2026-09-16"),
      completion("t|2026-09-15|legs", "workout", "2026-09-15"),
    ];
    const result = calculateStatistics({
      period: "week",
      anchor: "2026-09-16",
      today: "2026-09-16",
      timeZone: "UTC",
      coverageStartedAt: at("2026-09-01"),
      sourceEvents: [source],
      itemEvents: [],
      completions,
    });
    expect(result.completions).toBe(1);
    expect(result.active_days).toBe(1);
    expect(result.tools).toEqual([{ type: "workout", completions: 1 }]);
    expect(statisticsPreview({ today: "2026-09-16", timeZone: "UTC", completions })).toMatchObject({
      completions: 1,
      active_days: 1,
    });
  });

  it("compares with the same stretch of the previous period and keeps streaks honest about today", () => {
    const completions = ["2026-09-12", "2026-09-13", "2026-09-14", "2026-09-15"].map((day) =>
      completion(`t|${day}|task`, "tasks", day),
    );
    const result = calculateStatistics({
      period: "week",
      anchor: "2026-09-16",
      today: "2026-09-16",
      timeZone: "UTC",
      coverageStartedAt: at("2026-09-01"),
      sourceEvents: [source],
      itemEvents: [],
      completions,
    });
    // Week of 14 to 20, today is Wednesday (16): compares Monday through Wednesday with the previous Monday through
    // Wednesday.
    expect(result.previous).toMatchObject({ day_count: 3, completions: 0 });
    expect(result.completions).toBe(2);
    expect(result.streaks.active).toEqual({ current: 4, best: 4 });
    expect(previousAnchor("month", "2026-03-15")).toBe("2026-02-01");
  });

  it("follows a practice's streak and spreads marks by weekday and part of the day", () => {
    const completions = [
      completion(rhythmKey("2026-09-07", 1), "rhythm", "2026-09-07", 1, "07:00:00"),
      completion(rhythmKey("2026-09-14", 1), "rhythm", "2026-09-14", 1, "19:30:00"),
      completion("t|a|task", "tasks", "2026-09-15", 1, "14:00:00"),
    ];
    const result = calculateStatistics({
      period: "month",
      anchor: "2026-09-21",
      today: "2026-09-21",
      timeZone: "UTC",
      coverageStartedAt: at("2026-08-31"),
      sourceEvents: [{ ...source, recorded_at: at("2026-08-31") }],
      itemEvents: [item(1, "2026-08-31", "[1]")],
      completions,
    });
    const habit = result.habits.find((entry) => entry.item_id === "habit")!;
    // Mondays 07 and 14 done; today (Monday 21) not yet checked does not break the streak.
    expect(habit).toMatchObject({ streak: 2, best_streak: 2 });
    expect(result.streaks.rhythm.current).toBe(2);
    expect(result.weekdays[0]).toMatchObject({ dow: 1, performed: 2 });
    expect(result.parts).toEqual([
      { part: "morning", completions: 1 },
      { part: "afternoon", completions: 1 },
      { part: "evening", completions: 1 },
      { part: "night", completions: 0 },
    ]);
  });

  it("applies local dates, week/month/year boundaries, and rejects impossible dates", () => {
    expect(localDay("2026-09-14T02:30:00Z", "America/Sao_Paulo")).toBe("2026-09-13");
    expect(localDay("2026-09-14 02:30:00", "UTC")).toBe("2026-09-14");
    expect(periodBounds("week", "2026-09-27")).toMatchObject({ start: "2026-09-21", end: "2026-09-27" });
    expect(periodBounds("month", "2026-02-12")).toMatchObject({ start: "2026-02-01", end: "2026-02-28" });
    expect(periodBounds("year", "2026-02-12")).toMatchObject({ start: "2026-01-01", end: "2026-12-31" });
    expect(() => periodBounds("week", "2026-02-30")).toThrow("invalid_date");
  });

  it("previews only totals of the account's own active marks", () => {
    expect(
      statisticsPreview({
        today: "2026-09-20",
        timeZone: "UTC",
        completions: [
          completion("t|a|task", "tasks", "2026-09-01"),
          completion(rhythmKey("2026-09-14", 1), "rhythm", "2026-09-14"),
          completion("t|b|task", "tasks", "2026-09-14"),
          completion("t|c|task", "tasks", "2026-09-15", 0),
        ],
      }),
    ).toEqual({ since: "2026-09-01", completions: 3, active_days: 2, rhythm_done: 1 });
  });

  it("gives a new account nothing but zeros: no rows, history or streak to show", () => {
    const result = calculateStatistics({
      period: "month",
      anchor: "2026-09-20",
      today: "2026-09-20",
      timeZone: "UTC",
      coverageStartedAt: at("2026-09-20"),
      sourceEvents: [],
      itemEvents: [],
      completions: [],
    });
    expect(result).toMatchObject({
      completions: 0,
      tasks: 0,
      performed: 0,
      active_days: 0,
      habits: [],
      tools: [],
      sources: [],
      areas: [],
    });
    expect(result.planned ?? 0).toBe(0);
    expect(result.history.since).toBeNull();
    expect(result.streaks.active).toMatchObject({ current: 0, best: 0 });
    expect(result.weekdays.every((entry) => entry.completions === 0)).toBe(true);
    expect(result.days.every((day) => day.completions === 0 && !day.performed)).toBe(true);
    expect(statisticsPreview({ today: "2026-09-20", timeZone: "UTC", completions: [] })).toMatchObject({
      completions: 0,
      active_days: 0,
    });
  });
});

describe("free preview of Statistics (#90 A7)", () => {
  it("covers only the last 7 days: checks and streaks before the window do not count", async () => {
    const { statisticsPreviewRange } = await import("../shared/premium/limits");
    const range = statisticsPreviewRange("2026-09-20");
    expect(range).toEqual({ start: "2026-09-14", end: "2026-09-20" });
    const result = calculateStatistics({
      period: "week",
      anchor: "2026-09-20",
      today: "2026-09-20",
      timeZone: "UTC",
      coverageStartedAt: at("2026-09-01"),
      sourceEvents: [source],
      itemEvents: [item(1, "2026-09-01", "[1]")],
      completions: [
        completion(rhythmKey("2026-09-07", 1), "rhythm", "2026-09-07"),
        completion(rhythmKey("2026-09-14", 1), "rhythm", "2026-09-14"),
        completion("t|old|task", "tasks", "2026-09-13"),
        completion("t|new|task", "tasks", "2026-09-15"),
      ],
      range,
      since: range.start,
    });
    expect(result.days.map((day) => day.date)).toEqual([
      "2026-09-14",
      "2026-09-15",
      "2026-09-16",
      "2026-09-17",
      "2026-09-18",
      "2026-09-19",
      "2026-09-20",
    ]);
    expect(result).toMatchObject({
      start: "2026-09-14",
      end: "2026-09-20",
      tasks: 1,
      completions: 2,
      planned: 1,
      performed: 1,
    });
    expect(result.habits).toMatchObject([{ item_id: "habit", streak: 1, best_streak: 1 }]);
    expect(result.history.completions).toBe(2);
  });
});

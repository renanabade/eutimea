import { describe, expect, it } from "vitest";
import type { RecurrenceInput } from "../shared/schemas";
import { expandSeries } from "../shared/recurrence";
import { buildRecurrenceDraft } from "../src/features/calendar/recurrenceDraft";

const daily = { birthday: false, freq: "daily" as const, interval: 1, byDays: [], until: "" };

describe("calendar recurrence draft", () => {
  it("keeps count when editing series metadata and does not expand past the third day", () => {
    const saved = buildRecurrenceDraft(daily, { freq: "daily", count: 3 });
    expect(saved).toEqual({ freq: "daily", count: 3 });
    expect(expandSeries("2026-09-30", saved, "2026-09-30", "2026-10-10").map((day) => day.date)).toEqual([
      "2026-09-30",
      "2026-10-01",
      "2026-10-02",
    ]);
    expect(expandSeries("2026-09-30", saved, "2026-10-05", "2026-10-11")).toEqual([]);
  });

  it.each<RecurrenceInput>([
    { freq: "weekly", interval: 2, byDays: [1, 4], until: "2026-12-31", count: 20 },
    { freq: "daily", interval: 1, byDays: [], until: "2026-10-02", count: 3 },
    { freq: "monthly", count: 2 },
  ])("preserves the complete existing rule %j with unchanged controls", (base) => {
    const saved = buildRecurrenceDraft(
      {
        birthday: false,
        freq: base.freq,
        interval: base.interval ?? 1,
        byDays: base.byDays ?? [],
        until: base.until ?? "",
      },
      base,
    );
    expect(saved).toEqual(base);
  });

  it("preserves a birthday's existing rule when only its metadata changes", () => {
    expect(
      buildRecurrenceDraft({ ...daily, birthday: true, freq: "yearly" }, { freq: "yearly", interval: 1, count: 3 }),
    ).toEqual({ freq: "yearly", interval: 1, count: 3 });
  });

  it.each([
    [{ freq: "monthly" as const }, { freq: "monthly" }],
    [{ interval: 2 }, { freq: "daily", interval: 2 }],
    [{ until: "2026-10-10" }, { freq: "daily", until: "2026-10-10" }],
    [{ freq: "none" as const }, null],
  ])("applies supported deliberate control changes %j as before", (changes, expected) => {
    expect(buildRecurrenceDraft({ ...daily, ...changes }, { freq: "daily", count: 3 })).toEqual(expected);
  });

  it("applies deliberate weekday changes using the existing builder", () => {
    expect(
      buildRecurrenceDraft(
        { ...daily, freq: "weekly", byDays: [1, 5], interval: 2, until: "2026-12-31" },
        { freq: "weekly", byDays: [1, 4], interval: 2, until: "2026-12-31", count: 20 },
      ),
    ).toEqual({ freq: "weekly", byDays: [1, 5], interval: 2, until: "2026-12-31" });
  });

  it("keeps single events nonrecurring and builds new supported rules", () => {
    expect(buildRecurrenceDraft({ ...daily, freq: "none" }, null)).toBeNull();
    expect(
      buildRecurrenceDraft({ ...daily, freq: "weekly", interval: 2, byDays: [2, 4], until: "2026-12-31" }),
    ).toEqual({ freq: "weekly", interval: 2, byDays: [2, 4], until: "2026-12-31" });
    expect(buildRecurrenceDraft({ ...daily, birthday: true })).toEqual({ freq: "yearly" });
  });
});

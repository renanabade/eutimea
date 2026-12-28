import { describe, it, expect } from "vitest";
import { expandSeries } from "@shared/recurrence";

const dates = (occ: { date: string }[]) => occ.map((o) => o.date);

describe("recurrence (CONTRACTS §7, ARCHITECTURE §12)", () => {
  it("a single event only appears on its day, within the window", () => {
    expect(dates(expandSeries("2026-06-27", null, "2026-06-01", "2026-06-30"))).toEqual(["2026-06-27"]);
    expect(dates(expandSeries("2026-07-05", null, "2026-06-01", "2026-06-30"))).toEqual([]);
  });

  it("daily with interval respects the step", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily", interval: 2 }, "2026-06-01", "2026-06-07");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-03", "2026-06-05", "2026-06-07"]);
  });

  it("weekly byDays generates the right days", () => {
    // June 2026: the 1st is a Monday. byDays Mon(1)+Wed(3).
    const occ = expandSeries("2026-06-01", { freq: "weekly", byDays: [1, 3] }, "2026-06-01", "2026-06-10");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-03", "2026-06-08", "2026-06-10"]);
  });

  it("count limits the total occurrences of the rule", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily", count: 3 }, "2026-06-01", "2026-06-30");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);
  });

  it("until is inclusive", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily", until: "2026-06-03" }, "2026-06-01", "2026-06-30");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);
  });

  it("'cancel' exception removes only that day (without reorganizing the series)", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily" }, "2026-06-01", "2026-06-04", [
      { original_date: "2026-06-02", action: "cancel" },
    ]);
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-03", "2026-06-04"]);
  });

  it("'modify' exception marks the day as modified without removing it", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily" }, "2026-06-01", "2026-06-03", [
      { original_date: "2026-06-02", action: "modify" },
    ]);
    expect(occ.find((o) => o.date === "2026-06-02")?.modified).toBe(true);
  });

  it("monthly keeps the day of the month", () => {
    const occ = expandSeries("2026-01-15", { freq: "monthly" }, "2026-01-01", "2026-04-30");
    expect(dates(occ)).toEqual(["2026-01-15", "2026-02-15", "2026-03-15", "2026-04-15"]);
  });

  it("yearly repeats on the same month/day each year (birthday)", () => {
    const occ = expandSeries("2026-03-14", { freq: "yearly" }, "2026-01-01", "2029-12-31");
    expect(dates(occ)).toEqual(["2026-03-14", "2027-03-14", "2028-03-14", "2029-03-14"]);
  });

  it("yearly with interval skips years", () => {
    const occ = expandSeries("2026-06-10", { freq: "yearly", interval: 2 }, "2026-01-01", "2031-12-31");
    expect(dates(occ)).toEqual(["2026-06-10", "2028-06-10", "2030-06-10"]);
  });

  it("yearly count limits the total", () => {
    const occ = expandSeries("2026-05-01", { freq: "yearly", count: 3 }, "2026-01-01", "2040-12-31");
    expect(dates(occ)).toEqual(["2026-05-01", "2027-05-01", "2028-05-01"]);
  });

  it("yearly until is inclusive", () => {
    const occ = expandSeries("2026-05-01", { freq: "yearly", until: "2028-05-01" }, "2026-01-01", "2040-12-31");
    expect(dates(occ)).toEqual(["2026-05-01", "2027-05-01", "2028-05-01"]);
  });

  it("Feb 29 falls on Feb 28 in non-leap years (leap years keep 29)", () => {
    // 2024 and 2028 are leap years; 2025/2026/2027 are not.
    const occ = expandSeries("2024-02-29", { freq: "yearly" }, "2024-01-01", "2028-12-31");
    expect(dates(occ)).toEqual(["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
  });

  it("a Feb 28 birthday does NOT become 29 in a leap year (not to be confused with the 29 case)", () => {
    const occ = expandSeries("2026-02-28", { freq: "yearly" }, "2026-01-01", "2028-12-31");
    expect(dates(occ)).toEqual(["2026-02-28", "2027-02-28", "2028-02-28"]);
  });

  it("a moved occurrence appears on the new day, keeps the original and respects the window", () => {
    const weekly = { freq: "weekly" as const, byDays: [1] }; // Mondays from 2026-11-02
    const moved = [{ original_date: "2026-11-09", action: "modify" as const, moved_to: "2026-11-12" }];
    const inNov = expandSeries("2026-11-02", weekly, "2026-11-01", "2026-11-30", moved);
    expect(dates(inNov)).toEqual(["2026-11-02", "2026-11-12", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(inNov.find((o) => o.date === "2026-11-12")).toEqual({
      date: "2026-11-12",
      original_date: "2026-11-09",
      modified: true,
    });
    // A window with only the new day brings the occurrence; one with only the original day does not.
    expect(dates(expandSeries("2026-11-02", weekly, "2026-11-12", "2026-11-12", moved))).toEqual(["2026-11-12"]);
    expect(dates(expandSeries("2026-11-02", weekly, "2026-11-09", "2026-11-09", moved))).toEqual([]);
    // Moving does not change the rule's count or the other occurrences.
    const counted = expandSeries("2026-11-02", { ...weekly, count: 3 }, "2026-11-01", "2026-12-31", moved);
    expect(dates(counted)).toEqual(["2026-11-02", "2026-11-12", "2026-11-16"]);
    // A new date on a day the rule did not generate does not create an occurrence by itself.
    expect(
      dates(
        expandSeries("2026-11-02", weekly, "2026-11-01", "2026-11-30", [
          { original_date: "2026-11-10", action: "modify", moved_to: "2026-11-11" },
        ]),
      ),
    ).not.toContain("2026-11-11");
  });
});

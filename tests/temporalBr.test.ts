import { describe, expect, it } from "vitest";
import {
  formatCalendarDay,
  formatCalendarShort,
  formatClock,
  formatDayMonth,
  formatTodayDate,
  formatUpcomingDay,
} from "../src/lib/temporal";

const br = { region: "BR", hour_cycle: "auto" as const, date_format: "auto" as const };
const day = new Date(2026, 9, 22);

describe("Brazilian account", () => {
  it("shows the date as dd/mm/yyyy and the clock in 24h", () => {
    expect(formatCalendarShort(day, "en", br)).toBe("22/10/2026");
    expect(formatCalendarDay(day, "pt", br)).toContain("22/10/2026");
    expect(formatTodayDate(day, "pt", br)).toContain("22/10/2026");
    const clock = formatClock("15:05", "en", br);
    expect(clock).toMatch(/15/);
    expect(clock.toLowerCase()).not.toContain("pm");
  });

  it("respects a 12h clock chosen in the account", () => {
    const clock = formatClock("15:05", "en", { region: "BR", hour_cycle: "h12", date_format: "auto" });
    expect(clock.toLowerCase()).toMatch(/pm|3/);
  });
});

describe("short date", () => {
  const next = new Date(2027, 0, 5);
  it("shows the year only when it is not the current one", () => {
    expect(formatDayMonth(day, "pt", br, day)).toBe("22/10");
    expect(formatDayMonth(next, "pt", br, day)).toBe("05/01/2027");
    expect(formatDayMonth(next, "en", { region: "US" }, day)).toBe("Jan 5, 2027");
    expect(formatDayMonth(next, "en", { region: "US", date_format: "YMD" }, day)).toBe("2027-01-05");
  });

  it("a nearby day carries the weekday and follows the account's order", () => {
    expect(formatUpcomingDay(next, "pt", br)).toBe("ter., 05/01");
    expect(formatUpcomingDay(next, "en", { region: "US" })).toBe("Tue, Jan 5");
  });
});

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

describe("conta brasileira", () => {
  it("mostra a data como dd/mm/aaaa e o relógio em 24h", () => {
    expect(formatCalendarShort(day, "en", br)).toBe("22/10/2026");
    expect(formatCalendarDay(day, "pt", br)).toContain("22/10/2026");
    expect(formatTodayDate(day, "pt", br)).toContain("22/10/2026");
    const clock = formatClock("15:05", "en", br);
    expect(clock).toMatch(/15/);
    expect(clock.toLowerCase()).not.toContain("pm");
  });

  it("respeita um relógio de 12h escolhido na conta", () => {
    const clock = formatClock("15:05", "en", { region: "BR", hour_cycle: "h12", date_format: "auto" });
    expect(clock.toLowerCase()).toMatch(/pm|3/);
  });
});

describe("data curta", () => {
  const next = new Date(2027, 0, 5);
  it("só mostra o ano quando não é o de hoje", () => {
    expect(formatDayMonth(day, "pt", br, day)).toBe("22/10");
    expect(formatDayMonth(next, "pt", br, day)).toBe("05/01/2027");
    expect(formatDayMonth(next, "en", { region: "US" }, day)).toBe("Jan 5, 2027");
    expect(formatDayMonth(next, "en", { region: "US", date_format: "YMD" }, day)).toBe("2027-01-05");
  });

  it("dia próximo leva o dia da semana e segue a ordem da conta", () => {
    expect(formatUpcomingDay(next, "pt", br)).toBe("ter., 05/01");
    expect(formatUpcomingDay(next, "en", { region: "US" })).toBe("Tue, Jan 5");
  });
});

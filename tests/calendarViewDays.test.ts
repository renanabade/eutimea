import { describe, expect, it } from "vitest";
import { isoDate } from "@shared/occurrence";
import { viewDays } from "@/features/calendar/CalendarView";

describe("viewDays · início da semana pelo locale", () => {
  it("Semana começa no domingo quando weekStart=0", () => {
    // Quarta 2026-10-21 → semana Dom 18 … Sáb 24
    const cursor = new Date(2026, 9, 21, 12);
    const days = viewDays("week", cursor, "2026-10-21", 0);
    expect(days).toHaveLength(7);
    expect(isoDate(days[0]!)).toBe("2026-10-18");
    expect(isoDate(days[6]!)).toBe("2026-10-24");
  });

  it("Semana começa na segunda quando weekStart=1", () => {
    const cursor = new Date(2026, 9, 21, 12);
    const days = viewDays("week", cursor, "2026-10-21", 1);
    expect(isoDate(days[0]!)).toBe("2026-10-19");
    expect(isoDate(days[6]!)).toBe("2026-10-25");
  });

  it("Lista parte do selectedIso (a página ancora em hoje ao trocar de visão)", () => {
    const cursor = new Date(2026, 9, 1, 12);
    const days = viewDays("list", cursor, "2026-10-22", 1);
    expect(isoDate(days[0]!)).toBe("2026-10-22");
    expect(days).toHaveLength(30);
  });
});

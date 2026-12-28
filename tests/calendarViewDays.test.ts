import { describe, expect, it } from "vitest";
import { isoDate } from "@shared/occurrence";
import { viewDays } from "@/features/calendar/CalendarView";

describe("viewDays · start of the week by locale", () => {
  it("week starts on Sunday when weekStart=0", () => {
    // Wednesday 2026-10-21 → week Sun 18 … Sat 24
    const cursor = new Date(2026, 9, 21, 12);
    const days = viewDays("week", cursor, "2026-10-21", 0);
    expect(days).toHaveLength(7);
    expect(isoDate(days[0]!)).toBe("2026-10-18");
    expect(isoDate(days[6]!)).toBe("2026-10-24");
  });

  it("week starts on Monday when weekStart=1", () => {
    const cursor = new Date(2026, 9, 21, 12);
    const days = viewDays("week", cursor, "2026-10-21", 1);
    expect(isoDate(days[0]!)).toBe("2026-10-19");
    expect(isoDate(days[6]!)).toBe("2026-10-25");
  });

  it("List starts from selectedIso (the page anchors on today when switching views)", () => {
    const cursor = new Date(2026, 9, 1, 12);
    const days = viewDays("list", cursor, "2026-10-22", 1);
    expect(isoDate(days[0]!)).toBe("2026-10-22");
    expect(days).toHaveLength(30);
  });
});

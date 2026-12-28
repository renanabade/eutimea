import { describe, it, expect } from "vitest";
import { isoDate, fromIso, mondayOf, weekOccurrenceKey, dateOccurrenceKey, occurrenceKey } from "@shared/occurrence";

describe("occurrence (CONTRACTS §3–4)", () => {
  it("isoDate is local, not UTC", () => {
    // 2026-06-27 at local noon never turns into the previous/next day.
    expect(isoDate(new Date(2026, 5, 27, 12, 0, 0))).toBe("2026-06-27");
  });

  it("mondayOf collapses the whole week into the same Monday", () => {
    // 2026-06-27 is a Saturday; the Monday of that week is 2026-06-22.
    expect(mondayOf(fromIso("2026-06-27"))).toBe("2026-06-22");
    expect(mondayOf(fromIso("2026-06-22"))).toBe("2026-06-22"); // Monday itself
    expect(mondayOf(fromIso("2026-06-28"))).toBe("2026-06-22"); // Sunday still belongs to the same week
  });

  it("WEEKLY RESET: days from different weeks generate different keys", () => {
    const thisWeek = weekOccurrenceKey(fromIso("2026-06-24"), 3); // quarta
    const nextWeek = weekOccurrenceKey(fromIso("2026-07-01"), 3); // following Wednesday
    expect(thisWeek).not.toBe(nextWeek);
    expect(thisWeek).toBe("week-2026-06-22-dow-3");
    expect(nextWeek).toBe("week-2026-06-29-dow-3");
  });

  it("date and the generic dispatch agree", () => {
    const d = fromIso("2026-06-27");
    expect(occurrenceKey("date", { date: d })).toBe(dateOccurrenceKey(d));
  });

  it("identity requires itemId", () => {
    expect(() => occurrenceKey("identity", {})).toThrow();
    expect(occurrenceKey("identity", { itemId: "book42" })).toBe("book42");
  });
});

import { describe, it, expect } from "vitest";
import { isoDate, fromIso, mondayOf, weekOccurrenceKey, dateOccurrenceKey, occurrenceKey } from "@shared/occurrence";

describe("occurrence (CONTRACTS §3–4)", () => {
  it("isoDate é local, não UTC", () => {
    // 2026-06-27 ao meio-dia local nunca vira o dia anterior/seguinte.
    expect(isoDate(new Date(2026, 5, 27, 12, 0, 0))).toBe("2026-06-27");
  });

  it("mondayOf colapsa a semana inteira na mesma segunda", () => {
    // 2026-06-27 é sábado; a segunda da semana é 2026-06-22.
    expect(mondayOf(fromIso("2026-06-27"))).toBe("2026-06-22");
    expect(mondayOf(fromIso("2026-06-22"))).toBe("2026-06-22"); // a própria segunda
    expect(mondayOf(fromIso("2026-06-28"))).toBe("2026-06-22"); // domingo ainda é da mesma semana
  });

  it("RESET SEMANAL: dias de semanas diferentes geram chaves diferentes", () => {
    const thisWeek = weekOccurrenceKey(fromIso("2026-06-24"), 3); // quarta
    const nextWeek = weekOccurrenceKey(fromIso("2026-07-01"), 3); // quarta seguinte
    expect(thisWeek).not.toBe(nextWeek);
    expect(thisWeek).toBe("week-2026-06-22-dow-3");
    expect(nextWeek).toBe("week-2026-06-29-dow-3");
  });

  it("date e o despacho genérico concordam", () => {
    const d = fromIso("2026-06-27");
    expect(occurrenceKey("date", { date: d })).toBe(dateOccurrenceKey(d));
  });

  it("identity exige itemId", () => {
    expect(() => occurrenceKey("identity", {})).toThrow();
    expect(occurrenceKey("identity", { itemId: "book42" })).toBe("book42");
  });
});

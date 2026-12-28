// tests/planner.test.ts: the Studies scheduling engine (date generation). Pure.
import { describe, it, expect } from "vitest";
import {
  planDates,
  addDays,
  SPACED_OFFSETS,
  spacedLabel,
  revOf,
  trimToExam,
  studySeriesDates,
} from "../shared/planner";

describe("EST-03 · the counter and the save use the same dates", () => {
  it("cuts the series at the subject's already registered exam, same as what is saved", () => {
    const exam = { payload: { exam: true, discipline: "bio", date: "2026-11-09" } } as unknown as SourceItem;
    const cfg = { mode: "weekly" as const, weekdays: [1, 3, 5] };
    const dates = studySeriesDates("2026-10-28", cfg, [exam], "bio");
    expect(dates.every((d, i) => i === 0 || d <= "2026-11-09")).toBe(true);
    expect(dates).toEqual(trimToExam(planDates("2026-10-28", cfg), "2026-11-09"));
    // another subject is not cut by the biology exam
    expect(studySeriesDates("2026-10-28", cfg, [exam], "hist")).toEqual(planDates("2026-10-28", cfg));
  });
});
import type { SourceItem } from "../shared/types";

describe("planDates: date generation for Studies registration", () => {
  it("supports an explicit long period and user-selected review intervals", () => {
    expect(planDates("2028-01-01", { mode: "spaced", reviewOffsets: [0, 1, 7, 30], endDate: "2028-01-15" })).toEqual([
      "2028-01-01",
      "2028-01-02",
      "2028-01-08",
    ]);
    expect(planDates("2028-01-01", { mode: "everyN", everyN: 7, endDate: "2028-12-31" })).toHaveLength(53);
    expect(planDates("2028-01-01", { mode: "once", endDate: "2027-12-31" })).toEqual([]);
  });
  it("once → only the start date", () => {
    expect(planDates("2026-07-13", { mode: "once" })).toEqual(["2026-07-13"]);
  });

  it("spaced review → study + 5 reviews at D+1/D+3/D+7/D+14/D+30", () => {
    const d = planDates("2026-07-13", { mode: "spaced" });
    expect(d).toEqual(["2026-07-13", "2026-07-14", "2026-07-16", "2026-07-20", "2026-07-27", "2026-08-12"]);
    expect(d.length).toBe(SPACED_OFFSETS.length); // 6
  });

  it("every N days → starts at the beginning, step N, limited to the window", () => {
    const d = planDates("2026-07-13", { mode: "everyN", everyN: 3 });
    expect(d[0]).toBe("2026-07-13");
    expect(d[1]).toBe("2026-07-16");
    expect(d[2]).toBe("2026-07-19");
    // within ~8 weeks, without blowing up
    expect(d.length).toBeGreaterThan(3);
    expect(d.length).toBeLessThanOrEqual(40);
  });

  it("weekly (Mon/Wed/Fri) → only falls on those weekdays", () => {
    // 2026-07-13 is a Monday (dow 1)
    const d = planDates("2026-07-13", { mode: "weekly", weekdays: [1, 3, 5] });
    const dows = d.map((iso) => {
      const [y, m, dd] = iso.split("-").map(Number);
      return new Date(y!, m! - 1, dd!, 12).getDay();
    });
    expect(new Set(dows)).toEqual(new Set([1, 3, 5]));
    expect(d[0]).toBe("2026-07-13"); // Monday itself
    expect(d[1]).toBe("2026-07-15"); // quarta
    expect(d[2]).toBe("2026-07-17"); // sexta
  });

  it("weekly with no days chosen → falls only on the start (never empty)", () => {
    expect(planDates("2026-07-13", { mode: "weekly", weekdays: [] })).toEqual(["2026-07-13"]);
  });

  it("addDays crosses month and year correctly", () => {
    expect(addDays("2026-07-13", 30)).toBe("2026-08-12");
    expect(addDays("2026-12-25", 10)).toBe("2027-01-04");
  });
});

describe("spacedLabel: the 'd+N' whisper of the review (FE3: metacognition on Today)", () => {
  it("day 0 (the study) and indices outside the series have no label", () => {
    expect(spacedLabel(0)).toBe("");
    expect(spacedLabel(99)).toBe("");
  });
  it("each index maps to the established interval", () => {
    expect(spacedLabel(1)).toBe("d+1");
    expect(spacedLabel(2)).toBe("d+3");
    expect(spacedLabel(3)).toBe("d+7");
    expect(spacedLabel(4)).toBe("d+14");
    expect(spacedLabel(5)).toBe("d+30");
  });
  it("the rev index matches the position in SPACED_OFFSETS", () => {
    // the rev.i saved at registration (1…5) is precisely the index into SPACED_OFFSETS.
    for (let i = 1; i < SPACED_OFFSETS.length; i++) {
      expect(spacedLabel(i)).toBe(`d+${SPACED_OFFSETS[i]}`);
    }
  });
});

describe("revOf: reads the review embedded in the item (single source for the page and Today)", () => {
  const mk = (payload: Record<string, unknown>): SourceItem => ({
    id: "x",
    source_id: "s",
    user_id: "u",
    kind: "study",
    title: "t",
    payload,
    position: 0,
    hidden: false,
  });
  it("item without rev → null (not a review)", () => {
    expect(revOf(mk({ date: "2026-07-13" }))).toBeNull();
    expect(revOf(mk({ date: "2026-07-13", rev: null }))).toBeNull();
    expect(revOf(mk({ date: "2026-07-13", rev: {} }))).toBeNull();
  });
  it("review item → { i, of }", () => {
    expect(revOf(mk({ date: "2026-07-20", rev: { i: 3, of: 5 } }))).toEqual({ i: 3, of: 5 });
  });
  it("missing/invalid of falls to 0 (never breaks the render)", () => {
    expect(revOf(mk({ rev: { i: 1 } }))).toEqual({ i: 1, of: 0 });
  });
});

describe("trimToExam: a review that falls after the exam is noise", () => {
  it("cuts the reviews after the exam", () => {
    // study on 13/07, exam on 20/07: D+14 and D+30 fall after it and are useless
    const serie = planDates("2026-07-13", { mode: "spaced" });
    expect(trimToExam(serie, "2026-07-20")).toEqual(["2026-07-13", "2026-07-14", "2026-07-16", "2026-07-20"]);
  });

  it("keeps the review that falls ON THE DAY of the exam (there is still time to review)", () => {
    expect(trimToExam(["2026-07-13", "2026-07-20"], "2026-07-20")).toEqual(["2026-07-13", "2026-07-20"]);
  });

  it("never cuts the study itself, even with the exam before it", () => {
    // exam tomorrow: studying today still makes sense; reviewing 30 days from now does not
    const serie = planDates("2026-07-13", { mode: "spaced" });
    expect(trimToExam(serie, "2026-07-01")).toEqual(["2026-07-13"]);
  });

  it("with no registered exam, the series comes out whole", () => {
    const serie = planDates("2026-07-13", { mode: "spaced" });
    expect(trimToExam(serie, null)).toEqual(serie);
  });

  it("does not touch a single-item series", () => {
    expect(trimToExam(["2026-07-13"], "2026-07-01")).toEqual(["2026-07-13"]);
  });
});

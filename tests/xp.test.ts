// tests/xp.test.ts: the XP and account level rule (shared/xp.ts, ARCHITECTURE §13).
import { describe, expect, it } from "vitest";
import { levelForXp, levelProgress, markXp, totalXp, xpForLevel, type XpMark } from "../shared/xp";

const mark = (over: Partial<XpMark>): XpMark => ({
  localDate: "2026-11-03",
  planned: true,
  type: "tasks",
  sourceKey: "s|o|i",
  ...over,
});

describe("XP", () => {
  it("planned work is worth more: Rhythm 10, workout session 15, set 2, the rest 5", () => {
    expect(markXp(mark({ type: "rhythm" }))).toBe(10);
    expect(markXp(mark({ type: "workout", sourceKey: "w|2026-11-03|A" }))).toBe(15);
    expect(markXp(mark({ type: "workout", sourceKey: "w|2026-11-03|A:ex1:s2" }))).toBe(2);
    expect(markXp(mark({ type: "tasks" }))).toBe(5);
    expect(markXp(mark({ type: null }))).toBe(5); // source deleted: the credit remains
  });

  it("creating and checking on the same day is worth 1, up to 5 per day; a day with the full Rhythm adds 20", () => {
    const unplanned = Array.from({ length: 8 }, (_, i) => mark({ planned: false, sourceKey: `s|o|${i}` }));
    expect(totalXp(unplanned, 0)).toBe(5);
    expect(totalXp([...unplanned, mark({ planned: false, localDate: "2026-11-04" })], 0)).toBe(6);
    expect(totalXp([mark({ type: "rhythm" })], 2)).toBe(10 + 40);
  });

  it("a reading day adds 5; a day with a Finance entry or Notebook writing adds 3", () => {
    expect(totalXp([], 0, { readingDays: 2, financeDays: 3 })).toBe(10 + 9);
    expect(totalXp([], 0, { writingDays: 2 })).toBe(6);
  });
});

describe("level", () => {
  it("a curva: 0, 100, 300, 600, 1000", () => {
    expect([1, 2, 3, 4, 5].map(xpForLevel)).toEqual([0, 100, 300, 600, 1000]);
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(99)).toBe(1);
    expect(levelForXp(100)).toBe(2);
    expect(levelForXp(1000)).toBe(5);
  });

  it("progress respects the level already reached, which never drops", () => {
    expect(levelProgress(350)).toEqual({ level: 3, xp: 350, into: 50, span: 300 });
    expect(levelProgress(250, 3)).toMatchObject({ level: 3, into: 0 });
  });
});

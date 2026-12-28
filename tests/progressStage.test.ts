// R2-09: Progress opens gradually in the first week, counted by the days on which the account counted. The old rule
// (7 days of account with 3 counted) still graduates, so nobody goes backwards.
import { describe, expect, it } from "vitest";
import { accountAgeDays, pauseCardMode, progressStage, stageFromStreak } from "../src/lib/progressStage";
import type { AccountStreakResponse } from "../src/lib/completion";

describe("progressStage", () => {
  it("day 1, day 2, days 3 to 6 and graduated by counted days", () => {
    expect(progressStage(0, 0)).toBe("day1");
    expect(progressStage(1, 0.2)).toBe("day1");
    expect(progressStage(2, 1)).toBe("day2");
    expect(progressStage(3, 2)).toBe("day3");
    expect(progressStage(6, 6.9)).toBe("day3");
    expect(progressStage(7, 6)).toBe("graduated");
    expect(progressStage(12, 30)).toBe("graduated");
  });

  it("whoever came back days later does not skip a stage: the counted day matters, not the calendar", () => {
    expect(progressStage(1, 4)).toBe("day1");
    expect(progressStage(2, 6.5)).toBe("day2");
  });

  it("old rule: 7 days of account and 3 counted graduates; with fewer than 3 it does not", () => {
    expect(progressStage(3, 7)).toBe("graduated");
    expect(progressStage(2, 30)).toBe("day2");
    expect(progressStage(1, 30)).toBe("day1");
  });

  it("account age from the database created_at (no time zone) and invalid value", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(accountAgeDays("2026-12-03 12:00:00", now)).toBe(7);
    expect(accountAgeDays("2026-12-09T12:00:00Z", now)).toBe(1);
    expect(accountAgeDays("lixo", now)).toBe(0);
    expect(accountAgeDays(undefined, now)).toBe(0);
  });

  const streak = (over: Partial<AccountStreakResponse>) =>
    ({ best: 0, credited_days: 0, ...over }) as AccountStreakResponse;
  it("an old server without credited_days uses the best streak; 7 in a row already graduates", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(stageFromStreak(streak({ best: 2, credited_days: undefined }), "2026-12-09 12:00:00", now)).toBe("day2");
    expect(stageFromStreak(streak({ best: 7, credited_days: 1 }), "2026-12-09 12:00:00", now)).toBe("graduated");
    expect(stageFromStreak(streak({ best: 1, credited_days: 3 }), "2026-11-01 12:00:00", now)).toBe("graduated");
  });
});

describe("planned pause card", () => {
  const free = { days: [], used: 0, limit: 14, allowed: false };
  it("Premium sees the full card at any stage", () => {
    expect(pauseCardMode({ ...free, allowed: true }, "day1", 0)).toBe("full");
  });
  it("free with a pause inherited from former Premium sees the pause to be able to end it", () => {
    expect(pauseCardMode({ ...free, days: ["2026-12-10"] }, "day1", 0)).toBe("active");
  });
  it("free without a pause: preview only if graduated or with 5 days in a row", () => {
    expect(pauseCardMode(free, "day3", 4)).toBeNull();
    expect(pauseCardMode(free, "day3", 5)).toBe("preview");
    expect(pauseCardMode(free, "graduated", 0)).toBe("preview");
    expect(pauseCardMode(undefined, "graduated", 9)).toBeNull();
  });
});

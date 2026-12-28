import { describe, expect, it } from "vitest";
import { nextTaskOccurrence, taskCompletionKey, taskRecurrence, taskRecursOn } from "../shared/taskRecurrence";

describe("task recurrence", () => {
  it("keeps old payloads out of the occurrence system", () => {
    expect(taskRecurrence({ date: "2026-09-16" })).toBeNull();
    expect(taskCompletionKey("source", "item", { date: "2026-09-16" }, "2026-09-16")).toBe("source|item|item");
  });

  it("recognizes daily, weekly and monthly series from the start date", () => {
    expect(taskRecursOn({ date: "2026-09-16", recurrence: { frequency: "daily", interval: 2 } }, "2026-09-18")).toBe(
      true,
    );
    expect(taskRecursOn({ date: "2026-09-16", recurrence: { frequency: "daily", interval: 2 } }, "2026-09-17")).toBe(
      false,
    );
    expect(taskRecursOn({ date: "2026-09-16", recurrence: { frequency: "weekly", interval: 1 } }, "2026-09-23")).toBe(
      true,
    );
    expect(taskRecursOn({ date: "2026-01-31", recurrence: { frequency: "monthly", interval: 1 } }, "2026-02-28")).toBe(
      true,
    );
  });

  it("uses one key per occurrence without changing the series identity", () => {
    const payload = { date: "2026-09-16", recurrence: { frequency: "weekly", interval: 1 } };
    expect(taskCompletionKey("source", "item", payload, "2026-09-16")).toBe("source|2026-09-16|item");
    expect(taskCompletionKey("source", "item", payload, "2026-09-23")).toBe("source|2026-09-23|item");
  });

  it("finds the next occurrence and respects skipped occurrences", () => {
    const payload = {
      date: "2026-09-16",
      recurrence: { frequency: "daily", interval: 1 },
      recurrence_skips: ["2026-09-17"],
    };
    expect(nextTaskOccurrence(payload, "2026-09-17")).toBe("2026-09-18");
  });

  it("treats malformed recurrence as a plain task to preserve old data", () => {
    expect(taskRecurrence({ date: "2026-09-16", recurrence: { frequency: "hourly" } })).toBeNull();
    expect(taskRecurrence({ recurrence: { frequency: "daily" } })).toBeNull();
  });
});

describe("full repetition", () => {
  const p = (recurrence: Record<string, unknown>, date = "2026-11-02") => ({ date, recurrence });
  const next = (payload: Record<string, unknown>, from: string) => nextTaskOccurrence(payload, from);

  it("weekly on chosen days, every N weeks counting from the starting week", () => {
    // 2026-11-02 is a Monday. Mon and Wed, every 2 weeks.
    const payload = p({ frequency: "weekly", interval: 2, days: [1, 3] });
    expect(next(payload, "2026-11-02")).toBe("2026-11-02");
    expect(next(payload, "2026-11-03")).toBe("2026-11-04");
    expect(next(payload, "2026-11-05")).toBe("2026-11-16");
    expect(taskRecursOn(payload, "2026-11-09")).toBe(false);
  });

  it("yearly, with February 29 clamped to the end of the month", () => {
    const payload = p({ frequency: "yearly", interval: 1 }, "2028-02-29");
    expect(next(payload, "2028-03-01")).toBe("2029-02-28");
    expect(next(p({ frequency: "yearly", interval: 2 }), "2027-01-01")).toBe("2028-11-02");
  });

  it("ends on the end date and ignores invalid values", () => {
    const payload = p({ frequency: "daily", interval: 1, until: "2026-11-04" });
    expect(next(payload, "2026-11-04")).toBe("2026-11-04");
    expect(next(payload, "2026-11-05")).toBe("");
    expect(taskRecurrence(p({ frequency: "weekly", days: [9, "x"], until: "2020-01-01" }))).toEqual({
      frequency: "weekly",
      interval: 1,
    });
  });
});

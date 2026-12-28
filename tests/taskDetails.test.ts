import { describe, expect, it } from "vitest";
import { resetSubtasks, taskSubtasks } from "@/features/tasks/details";

describe("subtasks when completing a series", () => {
  it("clears the checks so the next occurrence is born clean", () => {
    const payload = {
      date: "2026-10-20",
      recurrence: { frequency: "daily", interval: 1 },
      subtasks: [
        { id: "a", title: "Aquecer", done: true },
        { id: "b", title: "Alongar", done: false },
      ],
    };
    const cleared = resetSubtasks(payload);
    expect(taskSubtasks(cleared).map((s) => s.done)).toEqual([false, false]);
    expect(cleared).not.toBe(payload);
  });

  it("does not rewrite the payload when nothing is checked", () => {
    const payload = {
      subtasks: [{ id: "a", title: "Aquecer", done: false }],
    };
    expect(resetSubtasks(payload)).toBe(payload);
  });
});

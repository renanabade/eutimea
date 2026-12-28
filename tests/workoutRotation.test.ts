// Sequential workout (#90 C1, C2): workout days and more than one session on the same day.
import { describe, expect, it } from "vitest";
import { makeSameDaySessionAnchor, workoutForDate, workoutSequenceIndex } from "../shared/workout";
import type { Source, SourceItem } from "../shared/types";

const item = (id: string, position: number) =>
  ({ id, title: id.toUpperCase(), position, hidden: 0, payload: {} }) as unknown as SourceItem;
const items = [item("a", 0), item("b", 1), item("c", 2)];
const source = (config: Record<string, unknown> = {}) =>
  ({ id: "w", hidden: 0, config: { mode: "sequence", ...config } }) as unknown as Source;
const day = (iso: string) => new Date(`${iso}T12:00:00`);
const key = (iso: string, id: string) => `w|${iso}|${id}`;

describe("workout days of the sequence", () => {
  it("Today only asks for a workout on the chosen days, and the order advances by completed session", () => {
    const src = source({ training_days: [1, 3, 5] }); // Mon, Wed, Fri
    const done = new Set([key("2026-11-02", "a")]); // segunda: A
    expect(workoutForDate(src, items, done, day("2026-11-03"))).toEqual([]); // Tuesday: free
    expect(workoutForDate(src, items, done, day("2026-11-04")).map((l) => l.item.id)).toEqual(["b"]); // Wednesday: B
    expect(
      workoutForDate(src, items, new Set([...done, key("2026-11-03", "b")]), day("2026-11-03")).map((l) => l.done),
    ).toEqual([true]); // done off schedule shows up
    expect(workoutForDate(source(), items, done, day("2026-11-03")).map((l) => l.item.id)).toEqual(["b"]); // no days: every day
  });
});

describe("second session on the same day", () => {
  it("the next one becomes current today and, the following day, the round counts both", () => {
    const done = new Set([key("2026-11-02", "a")]);
    const anchored = source({ rotation_anchor: makeSameDaySessionAnchor("w", done, day("2026-11-02"), "b") });
    expect(workoutSequenceIndex(anchored, items, done, day("2026-11-02"))).toBe(1); // today: B
    const both = new Set([...done, key("2026-11-02", "b")]);
    expect(workoutForDate(anchored, items, both, day("2026-11-02"))[0]).toMatchObject({ letter: "B", done: true });
    expect(workoutSequenceIndex(anchored, items, both, day("2026-11-03"))).toBe(2); // tomorrow: C
    expect(workoutSequenceIndex(anchored, items, done, day("2026-11-03"))).toBe(1); // B not done: stays on B
  });

  it("without a session anchor, two checks on the same day still count as one day", () => {
    const legacy = new Set([key("2026-11-02", "a"), key("2026-11-02", "b")]);
    expect(workoutSequenceIndex(source(), items, legacy, day("2026-11-03"))).toBe(1);
  });
});

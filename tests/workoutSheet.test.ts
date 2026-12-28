// tests/workoutSheet.test.ts: the executed workout plan (shared/workout.ts). The snapshot of the day does not
// change with the plan.
import { describe, expect, it } from "vitest";
import { encodeExecutedEntry, executedSheet, loadKey, SHEET_FLAG, type WorkoutEntry } from "../shared/workout";
import { buildWorkoutLog } from "../shared/workoutLog";

const entry = (id: string, name: string): WorkoutEntry => ({ id, name, sets: 3, repMin: 8, repMax: 12, unit: "kg" });

describe("executed workout plan", () => {
  it("reads the day's snapshot in the saved order and ignores other days, sessions and sets", () => {
    const flags = new Map<string, Map<string, string | null>>([
      [loadKey("s", "2026-11-04", "A", "e2"), new Map([[SHEET_FLAG, encodeExecutedEntry(entry("e2", "Remada"), 1)]])],
      [
        loadKey("s", "2026-11-04", "A", "e1"),
        new Map([
          [SHEET_FLAG, encodeExecutedEntry(entry("e1", "Supino"), 0)],
          ["load", "40"],
        ]),
      ],
      [
        loadKey("s", "2026-11-03", "A", "e1"),
        new Map([[SHEET_FLAG, encodeExecutedEntry(entry("e1", "Outro dia"), 0)]]),
      ],
      [
        loadKey("s", "2026-11-04", "B", "e1"),
        new Map([[SHEET_FLAG, encodeExecutedEntry(entry("e1", "Outra sessão"), 0)]]),
      ],
    ]);
    expect(executedSheet("s", "2026-11-04", "A", flags)?.map((e) => e.name)).toEqual(["Supino", "Remada"]);
    expect(executedSheet("s", "2026-11-05", "A", flags)).toBeNull();
    // The snapshot flag does not become a load record.
    expect(
      buildWorkoutLog("s", "A", flags, new Set())
        .get("e1")
        ?.find((d) => d.occ === "2026-11-04")?.legacy,
    ).toBe(true);
  });

  it("fits within the flag limit by shortening only the name", () => {
    const value = encodeExecutedEntry(entry("e1", "x".repeat(400)), 0);
    expect(value.length).toBeLessThanOrEqual(256);
    expect(JSON.parse(value)).toMatchObject({ o: 0, s: 3, a: 8, b: 12, u: "kg" });
  });
});

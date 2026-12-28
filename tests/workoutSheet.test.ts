// tests/workoutSheet.test.ts — a ficha executada (shared/workout.ts): a foto do dia não muda com a ficha.
import { describe, expect, it } from "vitest";
import { encodeExecutedEntry, executedSheet, loadKey, SHEET_FLAG, type WorkoutEntry } from "../shared/workout";
import { buildWorkoutLog } from "../shared/workoutLog";

const entry = (id: string, name: string): WorkoutEntry => ({ id, name, sets: 3, repMin: 8, repMax: 12, unit: "kg" });

describe("ficha executada", () => {
  it("lê a foto do dia na ordem gravada e ignora outros dias, sessões e séries", () => {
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
    // A flag da foto não vira registro de carga.
    expect(
      buildWorkoutLog("s", "A", flags, new Set())
        .get("e1")
        ?.find((d) => d.occ === "2026-11-04")?.legacy,
    ).toBe(true);
  });

  it("cabe no limite da flag encolhendo só o nome", () => {
    const value = encodeExecutedEntry(entry("e1", "x".repeat(400)), 0);
    expect(value.length).toBeLessThanOrEqual(256);
    expect(JSON.parse(value)).toMatchObject({ o: 0, s: 3, a: 8, b: 12, u: "kg" });
  });
});

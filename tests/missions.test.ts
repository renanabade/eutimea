// tests/missions.test.ts: daily missions (shared/missions.ts, ARCHITECTURE §13): stable draw, only from what the
// account uses, and the XP they yield.
import { describe, expect, it } from "vitest";
import { eligibleMissions, missionProgress, missionsXp, pickMissions } from "../shared/missions";

const full = { rhythmToday: 5, hasTasks: true, hasReading: true, hasWorkout: true };

describe("daily missions", () => {
  it("three per day, the XP one first, the others without repeating", () => {
    const missions = pickMissions("conta", "2026-11-03", full);
    expect(missions).toHaveLength(3);
    expect(missions[0]).toEqual({ kind: "xp", target: 30 });
    expect(new Set(missions.map((m) => m.kind)).size).toBe(3);
  });

  it("the same day gives the same missions, and different days may vary", () => {
    expect(pickMissions("conta", "2026-11-03", full)).toEqual(pickMissions("conta", "2026-11-03", full));
    const kinds = new Set(
      Array.from({ length: 14 }, (_, i) =>
        pickMissions("conta", `2026-11-${String(i + 1).padStart(2, "0")}`, full)
          .map((m) => m.kind)
          .join(),
      ),
    );
    expect(kinds.size).toBeGreaterThan(1);
  });

  it("only asks for what the account uses: without Rhythm or tasks, nothing about Rhythm or tasks", () => {
    const kinds = eligibleMissions({ rhythmToday: 0, hasTasks: false, hasReading: false, hasWorkout: false }).map(
      (m) => m.kind,
    );
    expect(kinds).toEqual(["early"]);
    expect(
      pickMissions("conta", "2026-11-03", { rhythmToday: 0, hasTasks: false, hasReading: false, hasWorkout: false }),
    ).toHaveLength(2);
    // Rhythm with one practice today: asks for 1, and "complete the Rhythm" only appears with two or more.
    expect(eligibleMissions({ rhythmToday: 1, hasTasks: false, hasReading: false, hasWorkout: false })[0]).toEqual({
      kind: "rhythm_count",
      target: 1,
    });
  });

  it("progress and XP: 10 per mission and 20 more on a day with all three", () => {
    const input = {
      xpToday: 42,
      rhythmDoneToday: 2,
      rhythmCompleteToday: false,
      tasksDoneToday: 0,
      readToday: true,
      workoutToday: false,
      earlyToday: true,
    };
    expect(missionProgress("xp", input)).toBe(42);
    expect(missionProgress("reading", input)).toBe(1);
    expect(missionProgress("task", input)).toBe(0);
    expect(
      missionsXp(
        new Map([
          ["2026-11-02", 3],
          ["2026-11-03", 1],
        ]),
      ),
    ).toBe(30 + 20 + 10);
  });
});

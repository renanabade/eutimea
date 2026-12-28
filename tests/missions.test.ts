// tests/missions.test.ts — missões diárias (shared/missions.ts, ARCHITECTURE §13): sorteio estável,
// só do que a conta usa, e o XP que rendem.
import { describe, expect, it } from "vitest";
import { eligibleMissions, missionProgress, missionsXp, pickMissions } from "../shared/missions";

const full = { rhythmToday: 5, hasTasks: true, hasReading: true, hasWorkout: true };

describe("missões diárias", () => {
  it("três por dia, a de XP primeiro, as outras sem repetir", () => {
    const missions = pickMissions("conta", "2026-11-03", full);
    expect(missions).toHaveLength(3);
    expect(missions[0]).toEqual({ kind: "xp", target: 30 });
    expect(new Set(missions.map((m) => m.kind)).size).toBe(3);
  });

  it("o mesmo dia dá as mesmas missões, e dias diferentes podem variar", () => {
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

  it("só pede o que a conta usa: sem Ritmo nem tarefas, nada de Ritmo ou tarefa", () => {
    const kinds = eligibleMissions({ rhythmToday: 0, hasTasks: false, hasReading: false, hasWorkout: false }).map(
      (m) => m.kind,
    );
    expect(kinds).toEqual(["early"]);
    expect(
      pickMissions("conta", "2026-11-03", { rhythmToday: 0, hasTasks: false, hasReading: false, hasWorkout: false }),
    ).toHaveLength(2);
    // Ritmo com uma prática hoje: pede 1, e "complete o Ritmo" só aparece com duas ou mais.
    expect(eligibleMissions({ rhythmToday: 1, hasTasks: false, hasReading: false, hasWorkout: false })[0]).toEqual({
      kind: "rhythm_count",
      target: 1,
    });
  });

  it("progresso e XP: 10 por missão e 20 a mais no dia com as três", () => {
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

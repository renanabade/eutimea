import { describe, expect, it } from "vitest";
import { activePlannerPeriod, mutatePlannerConfig, timetableForDate } from "../shared/plannerConfig";
import { getItemsForDate } from "../shared/engines";
import type { Source, SourceItem } from "../shared/types";

const p1 = { id: "p1", label: "2026.1", start: "2026-02-01", end: "2026-06-30" };
const p2 = { id: "p2", label: "2026.2", start: "2026-08-01", end: "2026-12-15" };

describe("terms inside Studies", () => {
  it("the current term follows the date, and during vacation the last one already started remains", () => {
    const config = { periods: [p2, p1] };
    expect(activePlannerPeriod(config, "2026-03-10")?.id).toBe("p1");
    expect(activePlannerPeriod(config, "2026-07-15")?.id).toBe("p1");
    expect(activePlannerPeriod(config, "2026-09-01")?.id).toBe("p2");
    expect(activePlannerPeriod(config, "2026-01-05")?.id).toBe("p1");
    expect(activePlannerPeriod({}, "2026-09-01")).toBeNull();
  });

  it("Today shows only the activities of the current term's subjects", () => {
    let result = mutatePlannerConfig(
      { disciplines: [{ key: "calc", label: "Cálculo", color: "#111" }] },
      { op: "add_period", period: p1, adopt_unassigned: true },
    );
    if (!result.ok) throw new Error(result.error);
    result = mutatePlannerConfig(result.config, { op: "add_period", period: p2 });
    if (!result.ok) throw new Error(result.error);
    result = mutatePlannerConfig(result.config, {
      op: "add_discipline",
      discipline: { key: "web", label: "Web", color: "#222", period: "p2" },
    });
    if (!result.ok) throw new Error(result.error);
    const source = { id: "s", type: "planner", hidden: false, config: result.config } as unknown as Source;
    const item = (id: string, discipline: string, date: string) =>
      ({
        id,
        source_id: "s",
        title: id,
        payload: { discipline, date },
        position: 0,
        hidden: false,
      }) as unknown as SourceItem;
    const items = [
      item("prova-calc", "calc", "2026-09-10"),
      item("prova-web", "web", "2026-09-10"),
      item("solta", "", "2026-09-10"),
    ];
    expect(getItemsForDate(source, items, new Date(2026, 8, 10)).map((l) => l.item_id)).toEqual(["prova-web", "solta"]);

    const removed = mutatePlannerConfig(result.config, { op: "delete_period", id: "p1" });
    if (!removed.ok) throw new Error(removed.error);
    const after = { ...source, config: removed.config } as Source;
    expect(getItemsForDate(after, items, new Date(2026, 8, 10)).map((l) => l.item_id)).toEqual([
      "prova-calc",
      "prova-web",
      "solta",
    ]);
  });

  it("the classes of the day are only from the current term's subjects", () => {
    const config = {
      periods: [p1, p2],
      disciplines: [
        { key: "calc", label: "Cálculo", color: "#111", period: "p1" },
        { key: "web", label: "Web", color: "#222", period: "p2" },
      ],
      classes: [
        { id: "a", discipline: "calc", weekday: 4, start: "08:00", end: "10:00" },
        { id: "b", discipline: "web", weekday: 4, start: "10:00", end: "12:00", room: "Lab 2" },
      ],
    };
    expect(timetableForDate(config, new Date(2026, 2, 12)).map((slot) => slot.label)).toEqual(["Cálculo"]);
    expect(timetableForDate(config, new Date(2026, 8, 10))).toMatchObject([{ label: "Web", detail: "Lab 2" }]);
  });

  it("refuses a term that ends before it starts", () => {
    expect(mutatePlannerConfig({}, { op: "add_period", period: { ...p1, end: "2026-01-01" } })).toEqual({
      ok: false,
      error: "invalid_period",
    });
  });
});

describe("left behind", () => {
  it("gathers overdue task and recent Studies activity of the current term, and ignores the rest", async () => {
    const { behindCandidates } = await import("../shared/engines");
    const tasks = { id: "t", type: "tasks", hidden: false, config: {} } as unknown as Source;
    const planner = {
      id: "pl",
      type: "planner",
      hidden: false,
      config: {
        periods: [p2],
        disciplines: [
          { key: "web", label: "Web", color: "#1", period: "p2" },
          { key: "old", label: "Velha", color: "#2", period: "p1" },
        ],
      },
    } as unknown as Source;
    const it = (id: string, payload: Record<string, unknown>) =>
      ({ id, title: id, payload, position: 0, hidden: false }) as unknown as SourceItem;
    const day = new Date(2026, 8, 10);
    expect(
      behindCandidates(
        tasks,
        [
          it("vencida", { date: "2026-09-08" }),
          it("today", { date: "2026-09-10" }),
          it("undated", {}),
          it("lixeira", { date: "2026-09-01", state: "trashed" }),
          it("fixada", { date: "2026-09-07", today: true }),
        ],
        day,
      ).map((l) => l.item_id),
    ).toEqual(["vencida"]);
    // The one pinned to Today stays in the day block instead of "Left behind".
    expect(
      getItemsForDate(tasks, [it("fixada", { date: "2026-09-07", today: true })], day).map((l) => l.item_id),
    ).toEqual(["fixada"]);
    expect(
      behindCandidates(
        planner,
        [
          it("ontem", { date: "2026-09-09", discipline: "web" }),
          it("antiga", { date: "2026-07-01", discipline: "web" }),
          it("outro-periodo", { date: "2026-09-09", discipline: "old" }),
        ],
        day,
      ).map((l) => [l.item_id, l.source_key]),
    ).toEqual([["ontem", "pl|2026-09-09|ontem"]]);
  });
});

import { describe, expect, it } from "vitest";
import type { SourceWithItems } from "../src/lib/sources";
import { projectCalendarSources, isSourceOccurrence } from "../src/features/calendar/calendarSourceProjection";
import { sourceKey } from "../shared/keys";

const source = (id: string, type: string, config: object, items: object[]): SourceWithItems =>
  ({
    id,
    type,
    title: id,
    config,
    items: items.map((item, position) => ({ id: `${id}-${position}`, position, hidden: false, ...item })),
    hidden: false,
  }) as SourceWithItems;
const monday = new Date(2026, 9, 5, 12);

describe("combined calendar source projection", () => {
  it("combines household, care, study activities, classes and fixed workouts without duplicate layers", () => {
    const home = source("home", "cycle", {}, [{ title: "Clean", payload: { freq: "diaria" } }]);
    const care = source("care", "cycle", {}, [{ title: "Care", payload: { freq: "semanal", dow: [1] } }]);
    const study = source(
      "study",
      "planner",
      {
        disciplines: [{ key: "d1", label: "Class" }],
        classes: [{ id: "class", discipline: "d1", weekday: 1, start: "09:00", end: "10:00", room: "Lab" }],
      },
      [{ title: "Review", payload: { date: "2026-10-05" } }],
    );
    const workout = source("workout", "workout", { mode: "fixed" }, [{ title: "Train", payload: { dow: [1] } }]);
    const layers = [home, care, study, workout].map((source) => ({ source, grade: false }));
    const before = JSON.stringify(layers);
    const rows = projectCalendarSources([...layers, { source: study, grade: true }, layers[0]!], [monday]);
    expect(rows.map((row) => row.title)).toEqual(["Clean", "Care", "Review", "Train", "Class"]);
    expect(new Set(rows.map((row) => row.source_key)).size).toBe(rows.length);
    expect(rows.every(isSourceOccurrence)).toBe(true);
    expect(rows.find((row) => row.title === "Review")?.source_key).toBe(sourceKey("study", "2026-10-05", "study-0"));
    expect(rows.find((row) => row.start_time === "09:00")).toMatchObject({
      source_id: "study",
      all_day: false,
      end_time: "10:00",
      location: "Lab",
    });
    expect(JSON.stringify(layers)).toBe(before);
  });

  it("shows a task only on its due day, never undated, past or trashed ones", () => {
    const tasks = source("tasks", "tasks", {}, [
      { title: "Due today", payload: { date: "2026-10-05" } },
      { title: "Overdue", payload: { date: "2026-10-01" } },
      { title: "Undated", payload: {} },
      { title: "Trashed", payload: { date: "2026-10-05", state: "trashed" } },
    ]);
    const tuesday = new Date(2026, 9, 6, 12);
    const rows = projectCalendarSources([{ source: tasks, grade: false }], [monday, tuesday]);
    expect(rows.map((row) => [row.title, row.date])).toEqual([["Due today", "2026-10-05"]]);
    expect(rows[0]).toMatchObject({ all_day: true, source_id: "tasks" });
  });

  it("respects date/cadence/hidden items and a 14-day timetable anchor", () => {
    const cycle = source("home", "cycle", {}, [
      { title: "Tuesday", payload: { freq: "semanal", dow: [2] } },
      { title: "Hidden", hidden: true, payload: { freq: "diaria" } },
    ]);
    const grade = source(
      "grade",
      "timetable",
      {
        timetable_cycle_days: 14,
        timetable_cycle_anchor: "2026-09-28",
        timetable: [
          { id: "g", weekday: 1, cycle_day: 7, start: "11:00", end: "12:00", label: "Second week", detail: "Room" },
        ],
      },
      [],
    );
    const layers = [
      { source: cycle, grade: false },
      { source: grade, grade: true },
    ];
    expect(projectCalendarSources(layers, [new Date(2026, 8, 28, 12)])).toEqual([]);
    expect(projectCalendarSources(layers, [monday]).map((row) => row.title)).toEqual(["Second week"]);
    expect(projectCalendarSources(layers, [new Date(2026, 9, 6, 12)]).map((row) => row.title)).toEqual(["Tuesday"]);
  });

  it("distinguishes source previews from editable agenda events", () => {
    expect(isSourceOccurrence({ event_id: "real-event", source_id: "calendar" } as any)).toBe(false);
  });
});

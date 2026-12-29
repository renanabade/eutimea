// tests/routinePause.test.ts: a paused routine has nothing due on the paused days, and only on those days.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { behindCandidates, comingCandidates, getItemsForDate } from "../shared/engines";
import { timetableForDate } from "../shared/plannerConfig";
import { readPause, withoutPause } from "../shared/routinePause";
import { workoutForDate } from "../shared/workout";
import type { Source, SourceItem, SourceType } from "../shared/types";
import { makeHarness, type Harness } from "./helpers/worker";

const pause = { from: "2026-12-10", until: "2026-12-20" };
const source = (type: SourceType, config: Record<string, unknown> = {}): Source => ({
  id: "s",
  user_id: "a",
  type,
  title: "Rotina",
  icon: null,
  color: null,
  config: { ...config, pause },
  position: 0,
  hidden: false,
  category_ids: [],
  scenario_id: null,
});
const item = (id: string, kind: SourceItem["kind"], payload: Record<string, unknown>): SourceItem => ({
  id,
  source_id: "s",
  user_id: "a",
  title: id,
  kind,
  payload,
  position: 0,
  hidden: false,
});
const day = (n: number) => new Date(2026, 11, n);

describe("routine pause by date", () => {
  it("Home and Workout: empty from the first to the last paused day, normal on both sides", () => {
    const home = source("cycle", { cycle_weeks: 4 });
    const chores = [item("louça", "chore", { dow: [], freq: "diaria" })];
    const gym = source("workout", { mode: "fixed" });
    const sessions = [item("A", "session", { dow: [0, 1, 2, 3, 4, 5, 6] })];
    const counts = (n: number) => [
      getItemsForDate(home, chores, day(n)).length,
      workoutForDate(gym, sessions, new Set(), day(n)).length,
    ];
    expect([9, 10, 20, 21].map(counts)).toEqual([
      [1, 1],
      [0, 0],
      [0, 0],
      [1, 1],
    ]);
    expect(getItemsForDate(withoutPause(home), chores, day(15))).toHaveLength(1);
  });

  it("Studies: classes, exams and what was left behind skip only the pause", () => {
    const study = source("planner", {
      disciplines: [{ key: "c", label: "Cálculo", color: "#111111" }],
      classes: [{ id: "k", discipline: "c", weekday: 2, start: "08:00", end: "10:00" }],
    });
    const items = [
      item("antes", "task", { date: "2026-12-08", discipline: "c" }),
      item("durante", "task", { date: "2026-12-15", discipline: "c" }),
      item("prova-pausada", "study", { date: "2026-12-19", exam: true }),
      item("prova", "study", { date: "2026-12-23", exam: true }),
    ];
    expect(timetableForDate(study.config, day(15))).toHaveLength(0);
    expect(timetableForDate(study.config, day(22))).toHaveLength(1);
    expect(behindCandidates(study, items, day(15))).toEqual([]);
    expect(behindCandidates(study, items, day(22)).map((line) => line.item_id)).toEqual(["antes"]);
    expect(comingCandidates(study, items, day(12)).map((line) => line.item_id)).toEqual(["prova"]);
  });

  it("does not touch the weekly Rhythm and ignores a malformed pause", () => {
    const rhythm = source("rhythm");
    const practice = [item("andar", "habit", { dow: 2, slot: "manha" })];
    expect(getItemsForDate(rhythm, practice, day(15))).toHaveLength(1);
    expect(readPause({ pause: { from: "ontem", until: null } })).toBeNull();
    expect(readPause({ pause: { from: "2026-12-20", until: "2026-12-10" } })).toBeNull();
    expect(readPause({ pause: { from: "2026-12-20" } })).toEqual({ from: "2026-12-20", until: null });
  });
});

describe("Studies: pause and subject folder on the server", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("survives the encrypted split, resumes cleanly and belongs to the owner only", async () => {
    const owner = await h.createUser("Dona");
    const other = await h.createUser("Outra");
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "planner",
      title: "Faculdade",
      config: { disciplines: [{ key: "c", label: "Cálculo", color: "#111111" }] },
      category_ids: [],
    });
    const url = `/api/sources/${created.json.source.id}/planner-config`;
    const config = async () => (await h.request(owner.token, "GET", "/api/sources")).json.sources[0].config;
    expect((await h.request(owner.token, "PATCH", url, { op: "set_pause", pause })).status).toBe(200);
    const link = { op: "update_discipline", key: "c", notebook: "pasta-1" };
    expect((await h.request(owner.token, "PATCH", url, link)).status).toBe(200);
    expect((await h.request(other.token, "PATCH", url, { op: "set_pause", pause: null })).status).toBe(404);
    expect(await config()).toMatchObject({ pause, disciplines: [{ label: "Cálculo", notebook: "pasta-1" }] });
    expect((await h.request(owner.token, "PATCH", url, { op: "set_pause", pause: null })).status).toBe(200);
    expect(await config()).not.toHaveProperty("pause");
  });
});

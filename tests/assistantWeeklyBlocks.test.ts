import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { capability } from "../worker/assistant/catalog";
import type { Env } from "../worker/env";
let h: Harness;
afterEach(async () => {
  await h?.dispose();
});
const days = [
  {
    weekday: "friday",
    start: "19:00",
    blocks: [
      { name: "matemática", duration_minutes: 90 },
      { name: "biologia", duration_minutes: 60 },
      { name: "redação", duration_minutes: 60 },
    ],
  },
];
it.each(["planner", "timetable"])("calculates durations and breaks once in %s", async (type) => {
  h = await makeHarness();
  const user = await h.createUser();
  const source = await h.request(user.token, "POST", "/api/sources", { type, title: "Estudo sintético" });
  const id = source.json.source.id;
  const env = { DB: h.db, APP_ENV: "test" } as Env;
  const ctx = { env, userId: user.id, effectId: crypto.randomUUID(), timezone: "UTC" };
  const operation = capability("upsert_weekly_blocks");
  expect(operation).toBeDefined();
  const result = (await operation!.execute({ source_id: id, break_minutes: 10, days }, ctx)) as { ok: boolean };
  expect(result.ok).toBe(true);
  expect(((await operation!.execute({ source_id: id, break_minutes: 10, days }, ctx)) as { ok: boolean }).ok).toBe(
    true,
  );
  const saved = (await h.request(user.token, "GET", "/api/sources?include_retired=1")).json.sources.find(
    (s: { id: string }) => s.id === id,
  );
  const slots = saved.config[type === "planner" ? "classes" : "timetable"];
  expect(slots).toHaveLength(3);
  expect(slots.map((s: { weekday: number; start: string; end: string }) => [s.weekday, s.start, s.end])).toEqual([
    [5, "19:00", "20:30"],
    [5, "20:40", "21:40"],
    [5, "21:50", "22:50"],
  ]);
  expect(saved.category_ids).toEqual([]);
});
it("rejects a schedule crossing midnight before any write and cannot change another account", async () => {
  h = await makeHarness();
  const user = await h.createUser(),
    other = await h.createUser();
  const source = await h.request(user.token, "POST", "/api/sources", { type: "timetable", title: "Grade sintética" });
  const id = source.json.source.id,
    env = { DB: h.db, APP_ENV: "test" } as Env;
  const operation = capability("upsert_weekly_blocks");
  expect(operation).toBeDefined();
  const overflow = await operation!.execute(
    { source_id: id, break_minutes: 10, days: [{ ...days[0], start: "23:00" }] },
    { env, userId: user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
  );
  expect(overflow).toMatchObject({ ok: false, error: "schedule_crosses_midnight" });
  const foreign = await operation!.execute(
    { source_id: id, break_minutes: 10, days },
    { env, userId: other.id, effectId: crypto.randomUUID(), timezone: "UTC" },
  );
  expect(foreign).toMatchObject({ ok: false, error: "source_not_found" });
  const saved = (await h.request(user.token, "GET", "/api/sources?include_retired=1")).json.sources.find(
    (s: { id: string }) => s.id === id,
  );
  expect(saved.config.timetable ?? []).toEqual([]);
});

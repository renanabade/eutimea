// tests/agenda-validation.test.ts: Calendar: REAL date/time validation + all_day override.
// Before, the schema accepted "2026-13-45"/"25:99" and an end before the start (they became impossible events), and
// the all_day override of "only this day" was dropped during expansion.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createEventSchema, updateEventSchema } from "@shared/schemas";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

describe("agenda: schema really validates date/time", () => {
  const base = { source_id: "s1", title: "Reunião", date: "2026-06-15" };

  it("rejects impossible month/day", () => {
    expect(createEventSchema.safeParse({ ...base, date: "2026-13-45" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, date: "2026-02-30" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, date: "2026-00-10" }).success).toBe(false);
  });

  it("accepts real dates (including leap days)", () => {
    expect(createEventSchema.safeParse({ ...base, date: "2026-06-15" }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, date: "2028-02-29" }).success).toBe(true); // 2028 leap year
    expect(createEventSchema.safeParse({ ...base, date: "2026-02-29" }).success).toBe(false); // 2026 is not
  });

  it("rejects impossible times", () => {
    expect(createEventSchema.safeParse({ ...base, start_time: "25:99" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, start_time: "24:00" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, start_time: "08:60" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, start_time: "09:30", end_time: "10:00" }).success).toBe(true);
  });

  // Changed on 2026-08-14: an end SMALLER than the start stopped being an error and became an event crossing
  // midnight (on-call shift, New Year's Eve, show ending 00:30). RFC 5545 §3.6.1 only requires an end after the
  // start IN TIME, never on the same date, and without an end-date column `end_time < start_time` itself already
  // carries the "+1 day" (shared/eventTime.ts). Zero duration is still refused.
  it("accepts an end before the start (crosses midnight), but rejects zero duration", () => {
    expect(createEventSchema.safeParse({ ...base, start_time: "23:00", end_time: "00:30" }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, start_time: "21:00", end_time: "06:00" }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, start_time: "10:00", end_time: "10:00" }).success).toBe(false);
    expect(
      createEventSchema.safeParse({ ...base, all_day: true, start_time: "10:00", end_time: "10:00" }).success,
    ).toBe(true);
  });

  it("rejects until < series start", () => {
    const rec = { freq: "daily" as const };
    expect(createEventSchema.safeParse({ ...base, recurrence: { ...rec, until: "2026-06-01" } }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, recurrence: { ...rec, until: "2026-06-30" } }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, recurrence: { ...rec, until: "2026-13-01" } }).success).toBe(false); // impossible date
  });

  it("updateEventSchema applies the same time rules", () => {
    expect(updateEventSchema.safeParse({ start_time: "23:00", end_time: "00:30" }).success).toBe(true);
    expect(updateEventSchema.safeParse({ start_time: "10:00", end_time: "10:00" }).success).toBe(false);
    expect(updateEventSchema.safeParse({ date: "2026-13-01" }).success).toBe(false);
    expect(updateEventSchema.safeParse({ start_time: "09:00", end_time: "10:00" }).success).toBe(true);
  });
});

describe("calendar: all_day override in expansion (end-to-end)", () => {
  let h: Harness;
  let user: TestUser;
  let sourceId: string;

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser();
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    sourceId = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("modifying 'only this day' can turn off all_day and gain a time", async () => {
    // daily series, ALL all-day
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Feriado",
      date: "2026-06-01",
      all_day: true,
      recurrence: { freq: "daily" },
    });
    expect(created.status).toBe(201);
    const seriesId = created.json.event.series_id;

    // "only this day" exception (2026-06-03): stops being all-day and gets a time
    const ex = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-06-03",
      action: "modify",
      payload: { all_day: false, start_time: "14:00", end_time: "15:00" },
    });
    expect(ex.status).toBe(200);

    const got = await h.request(user.token, "GET", `/api/agenda?source_id=${sourceId}&from=2026-06-01&to=2026-06-05`);
    const byDate = Object.fromEntries(got.json.occurrences.map((o: any) => [o.date, o]));
    expect(byDate["2026-06-01"].all_day).toBe(true); // normal day of the series: stays all-day
    expect(byDate["2026-06-03"].all_day).toBe(false); // override applied (used to come back true)
    expect(byDate["2026-06-03"].start_time).toBe("14:00");
  });

  it("'This day' with a new date moves only that occurrence and rejects an invalid date", async () => {
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Aula",
      date: "2026-07-06",
      start_time: "09:00",
      end_time: "10:00",
      recurrence: { freq: "weekly", byDays: [1] },
    });
    const seriesId = created.json.event.series_id;
    const bad = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-07-13",
      action: "modify",
      payload: { date: "13/07/2026" },
    });
    expect(bad.status).toBe(400);
    const moved = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-07-13",
      action: "modify",
      payload: { date: "2026-07-15", start_time: "18:00", end_time: "19:00" },
    });
    expect(moved.status).toBe(200);
    const got = await h.request(user.token, "GET", `/api/agenda?source_id=${sourceId}&from=2026-07-01&to=2026-07-31`);
    const aula = got.json.occurrences.filter((o: any) => o.series_id === seriesId);
    expect(aula.map((o: any) => o.date)).toEqual(["2026-07-06", "2026-07-15", "2026-07-20", "2026-07-27"]);
    const wednesday = aula.find((o: any) => o.date === "2026-07-15");
    expect(wednesday).toMatchObject({ original_date: "2026-07-13", start_time: "18:00", modified: true });
    expect(aula.find((o: any) => o.date === "2026-07-20").start_time).toBe("09:00");
    // Completion stays tied to the occurrence the rule generated.
    expect(wednesday.source_key).toContain("2026-07-13");
  });
});

describe("agenda — GET valida e limita a faixa [from, to] (anti-DoS do expandSeries)", () => {
  let h: Harness;
  let user: TestUser;
  let sourceId: string;
  const get = (qs: string) => h.request(user.token, "GET", `/api/agenda?source_id=${sourceId}&${qs}`);

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser();
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    sourceId = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("accepts the ranges the front end actually requests (1 day for Today; month; a generous year)", async () => {
    expect((await get("from=2026-07-18&to=2026-07-18")).status).toBe(200); // TodayCard: 1 day
    expect((await get("from=2026-06-29&to=2026-08-09")).status).toBe(200); // month (42-day grid)
    expect((await get("from=2026-01-01&to=2026-12-31")).status).toBe(200); // 364 days: year view
  });

  it("rejects a forged range with 422 (does not run expandSeries up to HARD_CAP)", async () => {
    expect((await get("from=2026-01-01&to=9999-12-31")).status).toBe(422); // the attack from the report
    expect((await get("from=2026-01-01&to=2028-01-01")).status).toBe(422); // ~731 days > 370
  });

  it("rejects an inverted range (from > to) with 422", async () => {
    expect((await get("from=2026-08-01&to=2026-07-01")).status).toBe(422);
  });

  it("rejects dates that are not a real ISO YYYY-MM-DD with 422", async () => {
    expect((await get("from=2026-6-1&to=2026-06-30")).status).toBe(422); // no leading zero
    expect((await get("from=2026-13-01&to=2026-13-05")).status).toBe(422); // unreal month
    expect((await get("from=2026-02-30&to=2026-03-01")).status).toBe(422); // unreal day
    expect((await get("from=ontem&to=hoje")).status).toBe(422); // lixo
  });

  it("missing ranges are still 400 missing_params (previous behavior intact)", async () => {
    expect((await get("from=2026-01-01")).status).toBe(400);
  });
});

describe("calendar: birthdays have their own identity and canonical yearly repetition", () => {
  let h: Harness;
  let user: TestUser;
  let sourceId: string;

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser("Aniversários");
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    sourceId = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("stores name and optional year, forces all-day and appears in following years", async () => {
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Lia",
      event_kind: "birthday",
      birth_year: 1992,
      date: "2026-08-12",
      all_day: false,
      start_time: "09:00",
      end_time: "10:00",
      tone: "urgente",
      recurrence: { freq: "daily" },
    });
    expect(created.status).toBe(201);
    expect(created.json.event).toMatchObject({
      title: "Lia",
      event_kind: "birthday",
      birth_year: 1992,
      all_day: true,
      start_time: null,
      end_time: null,
      tone: null,
      recurrence: { freq: "yearly" },
    });

    const nextYear = await h.request(
      user.token,
      "GET",
      `/api/agenda?source_id=${sourceId}&from=2027-08-01&to=2027-08-31`,
    );
    expect(nextYear.status).toBe(200);
    expect(nextYear.json.occurrences).toEqual([
      expect.objectContaining({ date: "2027-08-12", title: "Lia", event_kind: "birthday", birth_year: 1992 }),
    ]);
  });

  it("editing a birthday does not let it lose the yearly form", async () => {
    const row = await h.db
      .prepare("SELECT id FROM agenda_events WHERE source_id = ?1 AND event_kind = 'birthday' LIMIT 1")
      .bind(sourceId)
      .first<{ id: string }>();
    const updated = await h.request(user.token, "PATCH", `/api/agenda/events/${row!.id}`, {
      title: "Lia S.",
      birth_year: null,
      all_day: false,
      recurrence: { freq: "monthly" },
    });
    expect(updated.status).toBe(200);
    expect(updated.json.event).toMatchObject({
      title: "Lia S.",
      birth_year: null,
      all_day: true,
      recurrence: { freq: "yearly" },
    });
  });
});

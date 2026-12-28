// tests/agendaLeituraRapida.test.ts: reading the Calendar got cheaper (2026-08-12) and these tests guard the TWO
// things the optimization must not have broken:
//
//  1. the date cut cannot make anything disappear that the person should see. A series (and a birthday, which
//     stores freq=yearly) always stays, even starting years before the requested range;
//  2. `source_ids` cannot become a read door into someone else's source. CONTRACTS §9 now lives INSIDE the query
//     (owner-or-member subquery) instead of in a sourceAccess before it: if someone edits the SQL and drops the
//     filter, this is where it blows up.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

describe("calendar: reading by range and by several sources", () => {
  let h: Harness;
  let dona: TestUser;
  let estranha: TestUser;
  let calA: string;
  let calB: string;
  let calDaEstranha: string;

  const novo = (token: string, body: Record<string, unknown>) => h.request(token, "POST", "/api/agenda/events", body);

  beforeAll(async () => {
    h = await makeHarness();
    dona = await h.createUser("Dona");
    estranha = await h.createUser("Estranha");

    const a = await h.request(dona.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    calA = a.json.source.id;
    const b = await h.request(dona.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Família",
      category_ids: [],
    });
    calB = b.json.source.id;
    const x = await h.request(estranha.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Dela",
      category_ids: [],
    });
    calDaEstranha = x.json.source.id;

    // one-off INSIDE the window the tests request
    await novo(dona.token, { source_id: calA, title: "Dentista", date: "2026-08-14" });
    // one-off long BEFORE the window: exactly what the date cut must leave in the database
    await novo(dona.token, { source_id: calA, title: "Mudança", date: "2024-03-02" });
    // weekly series starting BEFORE the window: must keep appearing
    await novo(dona.token, { source_id: calA, title: "Terapia", date: "2025-01-08", recurrence: { freq: "weekly" } });
    // old birthday (stores freq=yearly on its own)
    await novo(dona.token, {
      source_id: calA,
      title: "Lia",
      event_kind: "birthday",
      birth_year: 1992,
      date: "1992-08-20",
    });
    // event on the SECOND calendar, to prove aggregation in a single request
    await novo(dona.token, { source_id: calB, title: "Jantar", date: "2026-08-16" });
    // the stranger's event, which must never leak
    await novo(estranha.token, { source_id: calDaEstranha, title: "Segredo dela", date: "2026-08-15" });
  });
  afterAll(() => h.dispose());

  const ler = (token: string, qs: string) => h.request(token, "GET", `/api/agenda?${qs}&from=2026-08-01&to=2026-08-31`);
  const titulos = (r: { json: { occurrences: { title: string }[] } }) =>
    [...new Set(r.json.occurrences.map((o) => o.title))].sort();

  it("old series and birthday survive the date cut; a one-off outside the range does not come", async () => {
    const r = await ler(dona.token, `source_id=${calA}`);
    expect(r.status).toBe(200);
    // "Mudança" (2024) stays out because it is one-off; "Terapia" (2025 series) and "Lia" (1992) come in
    expect(titulos(r)).toEqual(["Dentista", "Lia", "Terapia"]);
    // the series yields several occurrences within the month, not just one
    expect(r.json.occurrences.filter((o: { title: string }) => o.title === "Terapia").length).toBeGreaterThan(3);
  });

  it("source_ids brings both calendars in a single request", async () => {
    const r = await ler(dona.token, `source_ids=${calA},${calB}`);
    expect(r.status).toBe(200);
    expect(titulos(r)).toEqual(["Dentista", "Jantar", "Lia", "Terapia"]);
  });

  it("§9: requesting another account's source in source_ids returns nothing of it", async () => {
    const r = await ler(dona.token, `source_ids=${calA},${calDaEstranha}`);
    expect(r.status).toBe(200);
    expect(titulos(r)).not.toContain("Segredo dela");
    expect(titulos(r)).toEqual(["Dentista", "Lia", "Terapia"]);

    // and the stranger cannot reach the owner's calendar by the same path either
    const dela = await ler(estranha.token, `source_ids=${calA},${calDaEstranha}`);
    expect(dela.status).toBe(200);
    expect(titulos(dela)).toEqual(["Segredo dela"]);
  });

  it("§9: another account's source_id (singular) is still 404, without saying it exists", async () => {
    const r = await ler(dona.token, `source_id=${calDaEstranha}`);
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("not_found");
  });

  it("a nonexistent source is still 404 and an empty list is still 400", async () => {
    expect((await ler(dona.token, "source_id=nao-existe")).status).toBe(404);
    expect((await ler(dona.token, "source_ids=")).status).toBe(400);
  });

  it("a forged, overly long source list is refused instead of becoming a giant IN(...)", async () => {
    const muitas = Array.from({ length: 500 }, (_, i) => `f${i}`).join(",");
    expect((await ler(dona.token, `source_ids=${muitas}`)).status).toBe(422);
  });
});

// The OLD series that disappeared on its own. The expansion step started at the series start and walked day by day
// to the window: past HARD_CAP=10,000 days (~27 years) it gave up midway and the series simply did not appear, with
// no error or warning. It did not come from the UI (which stores birthdays in the current year), it came from
// import: .ics and Google carry the real date.
describe("recurrence: a series from decades ago does not disappear from today's window", () => {
  let h: Harness;
  let user: TestUser;
  let cal: string;

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser("Antiga");
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    cal = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("a birthday with the real 1950 date appears in 2026", async () => {
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: cal,
      title: "Vovó",
      event_kind: "birthday",
      birth_year: 1950,
      date: "1950-04-09",
    });
    const r = await h.request(user.token, "GET", `/api/agenda?source_id=${cal}&from=2026-04-01&to=2026-04-30`);
    expect(r.status).toBe(200);
    expect(r.json.occurrences).toEqual([
      expect.objectContaining({ date: "2026-04-09", title: "Vovó", event_kind: "birthday" }),
    ]);
  });

  it("a weekly series from 1990 still falls on the right days in 2026", async () => {
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: cal,
      title: "Coral",
      date: "1990-01-03",
      recurrence: { freq: "weekly" }, // Wednesday
    });
    const r = await h.request(user.token, "GET", `/api/agenda?source_id=${cal}&from=2026-06-01&to=2026-06-30`);
    const coral = r.json.occurrences
      .filter((o: { title: string }) => o.title === "Coral")
      .map((o: { date: string }) => o.date);
    // June 2026: the Wednesdays are 3, 10, 17 and 24
    expect(coral).toEqual(["2026-06-03", "2026-06-10", "2026-06-17", "2026-06-24"]);
  });
});

// `scope=calendars` is what kills the CASCADE: the client no longer needs to wait for /sources to say the ids
// before asking for the calendar. Since the slice is now by TYPE, not by list, §9 must still hold, which is what
// these tests require.
describe("agenda: scope=calendars (the server decides the scope)", () => {
  let h: Harness;
  let dona: TestUser;
  let estranha: TestUser;

  beforeAll(async () => {
    h = await makeHarness();
    dona = await h.createUser("DonaScope");
    estranha = await h.createUser("EstranhaScope");

    const mk = async (u: TestUser, tipo: string, titulo: string) =>
      (await h.request(u.token, "POST", "/api/sources", { type: tipo, title: titulo, category_ids: [] })).json.source
        .id;
    const ev = (u: TestUser, sid: string, title: string, date: string) =>
      h.request(u.token, "POST", "/api/agenda/events", { source_id: sid, title, date });

    const c1 = await mk(dona, "calendar", "Agenda");
    const c2 = await mk(dona, "calendar", "Família");
    await mk(dona, "tasks", "Tarefas"); // source that is NOT a calendar: cannot enter the scope
    const dela = await mk(estranha, "calendar", "Dela");

    await ev(dona, c1, "Dentista", "2026-08-14");
    await ev(dona, c2, "Jantar", "2026-08-16");
    await ev(estranha, dela, "Segredo dela", "2026-08-15");
  });
  afterAll(() => h.dispose());

  const ler = (u: TestUser) => h.request(u.token, "GET", "/api/agenda?scope=calendars&from=2026-08-01&to=2026-08-31");

  it("brings all my calendars without me saying which ones", async () => {
    const r = await ler(dona);
    expect(r.status).toBe(200);
    expect(r.json.occurrences.map((o: { title: string }) => o.title).sort()).toEqual(["Dentista", "Jantar"]);
  });

  it("§9: does not leak another account's calendar, not even with the same range", async () => {
    expect((await ler(dona)).json.occurrences.map((o: { title: string }) => o.title)).not.toContain("Segredo dela");
    expect((await ler(estranha)).json.occurrences.map((o: { title: string }) => o.title)).toEqual(["Segredo dela"]);
  });

  it("without a range it is still 400, even with scope", async () => {
    expect((await h.request(dona.token, "GET", "/api/agenda?scope=calendars")).status).toBe(400);
  });

  it("a forged range is still 422, even with scope", async () => {
    expect(
      (await h.request(dona.token, "GET", "/api/agenda?scope=calendars&from=2026-01-01&to=9999-12-31")).status,
    ).toBe(422);
  });
});

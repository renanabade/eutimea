// tests/rhythmStreakRoute.test.ts: the Rhythm streak through the real ROUTE, with real D1.
//
// The core (tests/rhythmStreak.test.ts) proves the RULE. This file proves what only the database can prove: that
// the streak is rebuilt from the existing `completion_log` (no new table, no migration, no backfill), that it is
// scoped by account (CONTRACTS §9) and that the SERVER decides what day today is, from the account's time zone.
//
// The harness starts an EMPTY D1, so everything this test asserts about "history" it seeds by hand, exactly as the
// data would exist in an old account, because the key is the same one the engine writes.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { sourceKey } from "../shared/keys";
import { weekOccurrenceKey, fromIso, isoDate } from "../shared/occurrence";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

const TZ = "America/Sao_Paulo";
const hojeEm = (tz: string) => new Date().toLocaleDateString("en-CA", { timeZone: tz });

/** Creates a rhythm source with N "every day" items, born long ago. */
async function ritmoCom(userId: string, itens: string[], nascidoEm = "2020-01-01 00:00:00") {
  const sourceId = randomUUID();
  await h.db
    .prepare(
      `INSERT INTO sources (id, user_id, type, title, config_json, position)
     VALUES (?1, ?2, 'rhythm', 'Ritmo', '{"occurrence_granularity":"week"}', 0)`,
    )
    .bind(sourceId, userId)
    .run();
  const ids: string[] = [];
  for (const titulo of itens) {
    const id = randomUUID();
    ids.push(id);
    await h.db
      .prepare(
        `INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at)
       VALUES (?1, ?2, ?3, ?4, '{}', 0, ?5)`,
      )
      .bind(id, sourceId, userId, titulo, nascidoEm)
      .run();
  }
  return { sourceId, ids };
}

/** Checks `ids` on day `iso` with the SAME key the engine writes: that is what makes the history real. */
async function marcar(userId: string, sourceId: string, iso: string, ids: string[]) {
  const d = fromIso(iso);
  for (const id of ids) {
    const key = sourceKey(sourceId, weekOccurrenceKey(d, d.getDay()), id);
    await h.db
      .prepare(
        `INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 1, datetime('now'), datetime('now'))`,
      )
      .bind(key, userId, sourceId, weekOccurrenceKey(d, d.getDay()))
      .run();
  }
}

function diasAtras(n: number, tz = TZ): string[] {
  const hoje = fromIso(hojeEm(tz));
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - i, 12);
    out.push(isoDate(d));
  }
  return out;
}

describe("CONTRATO · GET /completion/rhythm-streak", () => {
  it("rebuilds the history of an OLD account from the already stored keys alone", async () => {
    const u = await h.createUser("Veterana", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["acordar", "ler"]);
    for (const dia of diasAtras(6)) await marcar(u.id, sourceId, dia, ids);

    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(200);
    expect(r.json.current).toBe(6);
    expect(r.json.best).toBe(6);
    expect(r.json.today).toEqual({ programmed: 2, done: 2 });
  });

  it("a partial day cuts the streak; an open today does not", async () => {
    const u = await h.createUser("Parcial", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["a", "b"]);
    const [d1, d2, d3, hoje] = diasAtras(4);
    await marcar(u.id, sourceId, d1!, ids);
    await marcar(u.id, sourceId, d2!, [ids[0]!]); // parcial
    await marcar(u.id, sourceId, d3!, ids);
    void hoje; // today stays open on purpose

    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.json.current).toBe(1); // only the day before today; the partial one cut before it
    expect(r.json.today).toEqual({ programmed: 2, done: 0 });
  });

  it("an account with no check at all answers zero, without error and without a scoreboard", async () => {
    const u = await h.createUser("Nova", { timeZone: TZ });
    const { sourceId } = await ritmoCom(u.id, ["a"]);
    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ current: 0, best: 0 });
  });

  it("§9 · another account's streak does not leak, not even as a number", async () => {
    const dona = await h.createUser("Dona", { timeZone: TZ });
    const alheia = await h.createUser("Alheia", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(dona.id, ["a"]);
    for (const dia of diasAtras(5)) await marcar(dona.id, sourceId, dia, ids);

    const r = await h.request(alheia.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(404);
    expect(r.json.current).toBeUndefined();
  });

  it("a source that is not a rhythm is refused (the streak does not exist outside the Rhythm)", async () => {
    const u = await h.createUser("Lista", { timeZone: TZ });
    const sourceId = randomUUID();
    await h.db
      .prepare(
        `INSERT INTO sources (id, user_id, type, title, config_json, position)
       VALUES (?1, ?2, 'list', 'Compras', '{}', 0)`,
      )
      .bind(sourceId, u.id)
      .run();
    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.status).toBe(422);
  });

  it("an item created TODAY does not charge for the past: adding a habit does not kill the streak", async () => {
    const u = await h.createUser("Cresce", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["antigo"]);
    for (const dia of diasAtras(8)) await marcar(u.id, sourceId, dia, ids);

    // a new item, born now, and already checked today
    const novo = randomUUID();
    await h.db
      .prepare(
        `INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at)
       VALUES (?1, ?2, ?3, 'novo', '{}', 1, datetime('now'))`,
      )
      .bind(novo, sourceId, u.id)
      .run();
    await marcar(u.id, sourceId, hojeEm(TZ), [novo]);

    const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(r.json.current, "o hábito novo cobrou dias em que não existia").toBe(8);
  });

  it("the SERVER decides the day, from the account's time zone, not the client", async () => {
    // Kiritimati (UTC+14) and Niue (UTC-11) are 25h apart: for much of the day they are on different calendar
    // dates. Two accounts with the SAME history written on each one's local date must answer by THEIR date, without
    // the client sending anything.
    const leste = await h.createUser("Leste", { timeZone: "Pacific/Kiritimati" });
    const oeste = await h.createUser("Oeste", { timeZone: "Pacific/Niue" });
    for (const [u, tz] of [
      [leste, "Pacific/Kiritimati"],
      [oeste, "Pacific/Niue"],
    ] as const) {
      const { sourceId, ids } = await ritmoCom(u.id, ["a"]);
      for (const dia of diasAtras(3, tz)) await marcar(u.id, sourceId, dia, ids);
      const r = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
      expect(r.status).toBe(200);
      expect(r.json.current, `${tz}: a sequência não fechou no fuso da conta`).toBe(3);
    }
  });

  it("recognizes each day once, keeps milestones and best streak, and allows hiding only the presentation", async () => {
    const u = await h.createUser("Acumulado", { timeZone: TZ });
    const { sourceId, ids } = await ritmoCom(u.id, ["a"]);
    const dates = diasAtras(7);
    await h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(u.id).run();
    // The days that have passed come from the history; today's is checked through the route, which writes the
    // complete day along with the check (the GET only recognizes an already closed day).
    for (const day of dates.slice(0, -1)) await marcar(u.id, sourceId, day, ids);
    const todayDate = fromIso(dates.at(-1)!);
    expect(
      (
        await h.request(u.token, "POST", "/api/completion/toggle", {
          source_key: sourceKey(sourceId, weekOccurrenceKey(todayDate, todayDate.getDay()), ids[0]!),
          done: true,
        })
      ).status,
    ).toBe(200);

    const first = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(first.json).toMatchObject({ current: 7, best: 7, recognized_days: 7, new_milestones: [7] });
    expect(first.json.week).toHaveLength(7);
    expect(first.json.considered_since).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const today = fromIso(dates.at(-1)!);
    await h.db
      .prepare("UPDATE completion_log SET done=0 WHERE user_id=?1 AND source_id=?2 AND scope_key=?3")
      .bind(u.id, sourceId, weekOccurrenceKey(today, today.getDay()))
      .run();
    const repeated = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(repeated.json).toMatchObject({ best: 7, recognized_days: 7, new_milestones: [] });
    expect(repeated.json.milestones.map((item: { days: number }) => item.days)).toEqual([7]);

    const prefs = await h.request(u.token, "PATCH", "/api/auth/me", {
      rhythm_progress_hidden: true,
      rhythm_celebrations_hidden: true,
    });
    expect(prefs.json.user).toMatchObject({ rhythm_progress_hidden: true, rhythm_celebrations_hidden: true });
    const hidden = await h.request(u.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(hidden.json).toMatchObject({ progress_hidden: true, celebrations_hidden: true, recognized_days: 7 });
    const exported = await h.request(u.token, "GET", "/api/auth/export");
    expect(exported.json.rhythm_day_recognitions).toHaveLength(7);
    expect(exported.json.rhythm_milestones.map((item: { days: number }) => item.days)).toEqual([7]);
    expect((await h.request(u.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
    expect(
      (await h.db.prepare("SELECT * FROM rhythm_day_recognitions WHERE user_id=?1").bind(u.id).all()).results,
    ).toEqual([]);
  });
});

import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIMITS } from "../shared/limits";
import type { Env } from "../worker/env";
import { upsertAgendaException } from "../worker/lib/agendaExceptions";
import { __resetCryptoCachesForTests, decryptField, getOrCreateDek } from "../worker/lib/contentCrypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");
const date = "2026-09-13";
let h: Harness, env: Env, owner: TestUser, member: TestUser, stranger: TestUser;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
  env = { DB: h.db, APP_ENV: "test", ASSETS: { fetch: async () => new Response() }, CONTENT_KEK: KEK } as Env;
  owner = await h.createUser("Synthetic exception owner");
  member = await h.createUser("Synthetic exception member");
  stranger = await h.createUser("Synthetic exception stranger");
});
afterAll(async () => {
  await h?.dispose();
});

async function fixture(ownerId = owner.id) {
  const sourceId = crypto.randomUUID(),
    seriesId = crypto.randomUUID(),
    eventId = crypto.randomUUID();
  await h.db.batch([
    h.db
      .prepare(
        "INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'calendar','Synthetic calendar','{}',0)",
      )
      .bind(sourceId, ownerId),
    h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(sourceId, member.id),
    h.db
      .prepare(
        "INSERT INTO agenda_events(id,user_id,source_id,series_id,title,date,recurrence_json) VALUES(?1,?2,?3,?4,'Synthetic series','2026-09-06','{\"freq\":\"weekly\"}')",
      )
      .bind(eventId, ownerId, sourceId, seriesId),
  ]);
  return { sourceId, seriesId, eventId };
}
type ExceptionRow = {
  id: string;
  user_id: string;
  action: string;
  payload_json: string;
  title_enc: string | null;
  location_enc: string | null;
  enc: number;
};
async function row(seriesId: string, originalDate = date) {
  return h.db
    .prepare("SELECT * FROM agenda_exceptions WHERE series_id=?1 AND original_date=?2")
    .bind(seriesId, originalDate)
    .first<ExceptionRow>();
}

describe("upsertAgendaException · D1 and content encryption", () => {
  it("returns HTTP conflict after bounded retries without overwriting ciphertext for another id", async () => {
    const f = await fixture(),
      input = {
        series_id: f.seriesId,
        original_date: date,
        action: "modify" as const,
        payload: { title: "Synthetic retained" },
      };
    await upsertAgendaException(env, member.id, input);
    const before = await row(f.seriesId);
    let reads = 0;
    const db = {
      prepare(sql: string) {
        const statement = h.db.prepare(sql);
        if (!sql.startsWith("SELECT id FROM agenda_exceptions")) return statement;
        return {
          bind(...values: unknown[]) {
            const bound = statement.bind(...values);
            return {
              async first() {
                await bound.first();
                reads++;
                return null;
              },
            };
          },
        };
      },
      batch: (statements: D1PreparedStatement[]) => h.db.batch(statements),
    } as D1Database;
    const response = await h.requestWithEnv({ DB: db }, member.token, "POST", "/api/agenda/exceptions", {
      ...input,
      payload: { title: "Synthetic rejected" },
    });
    expect(response.status).toBe(409);
    expect(response.json).toEqual({ error: "conflict" });
    expect(reads).toBe(3);
    expect(await row(f.seriesId)).toEqual(before);
  });

  it("keeps the winning row id and ciphertext compatible when two first edits race", async () => {
    const f = await fixture();
    let readers = 0,
      release!: () => void;
    const bothRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Only coordinate the first two existence reads; every query/write still runs on D1.
    const db = {
      prepare(sql: string) {
        const statement = h.db.prepare(sql);
        if (!sql.startsWith("SELECT id FROM agenda_exceptions")) return statement;
        return {
          bind(...values: unknown[]) {
            const bound = statement.bind(...values);
            return {
              async first() {
                const found = await bound.first();
                if (++readers <= 2) {
                  if (readers === 2) release();
                  await bothRead;
                }
                return found;
              },
            };
          },
        };
      },
    } as D1Database;
    const results = await Promise.all(
      ["Synthetic first", "Synthetic second"].map((title) =>
        upsertAgendaException({ ...env, DB: db }, member.id, {
          series_id: f.seriesId,
          original_date: date,
          action: "modify",
          payload: { title },
        }),
      ),
    );
    const stored = (await row(f.seriesId))!,
      dek = (await getOrCreateDek(h.db, env, owner.id))!;
    const title = await decryptField(stored.title_enc!, dek, "agenda_exceptions", stored.id, "title");
    expect(["Synthetic first", "Synthetic second"]).toContain(title);
    expect(results).toEqual([
      { ok: true, id: stored.id },
      { ok: true, id: stored.id },
    ]);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE series_id=?1")
        .bind(f.seriesId)
        .first<{ n: number }>())!.n,
    ).toBe(1);
  });

  it("lets a member create/edit with the owner's DEK and stable id/AAD, then cancel clears every override", async () => {
    const f = await fixture(),
      sibling = await fixture();
    const input = { series_id: f.seriesId, original_date: date, action: "modify" as const };
    const payload = {
      title: "Synthetic café ☕",
      location: "  Synthetic room 1  ",
      start_time: "09:00",
      all_day: false,
      tone: null,
    };
    const created = await upsertAgendaException(env, member.id, { ...input, payload });
    const first = (await row(f.seriesId))!;
    expect(created).toEqual({ ok: true, id: first.id });
    expect(first).toMatchObject({ user_id: owner.id, action: "modify", enc: 1 });
    expect(JSON.parse(first.payload_json)).toEqual({ start_time: "09:00", all_day: false, tone: null });
    const dek = (await getOrCreateDek(h.db, env, owner.id))!;
    expect(await decryptField(first.title_enc!, dek, "agenda_exceptions", first.id, "title")).toBe(payload.title);
    expect(await decryptField(first.location_enc!, dek, "agenda_exceptions", first.id, "location")).toBe(
      "Synthetic room 1",
    );
    const memberDek = (await getOrCreateDek(h.db, env, member.id))!;
    await expect(decryptField(first.title_enc!, memberDek, "agenda_exceptions", first.id, "title")).rejects.toThrow();
    await expect(decryptField(first.title_enc!, dek, "agenda_exceptions", "different-id", "title")).rejects.toThrow();

    await upsertAgendaException(env, owner.id, {
      ...input,
      series_id: sibling.seriesId,
      payload: { title: "Synthetic sibling" },
    });
    await upsertAgendaException(env, owner.id, {
      ...input,
      original_date: "2026-09-20",
      payload: { title: "Synthetic next week" },
    });
    const siblingBefore = await row(sibling.seriesId),
      nextBefore = await row(f.seriesId, "2026-09-20");
    const eventsBefore = await h.db
      .prepare("SELECT * FROM agenda_events WHERE source_id IN (?1,?2)")
      .bind(f.sourceId, sibling.sourceId)
      .all();
    expect(
      await upsertAgendaException(env, owner.id, {
        ...input,
        payload: { title: "Synthetic edited — amanhã", location: " Synthetic room 2 ", end_time: "11:00" },
      }),
    ).toEqual(created);
    const edited = (await row(f.seriesId))!;
    expect(edited.id).toBe(first.id);
    expect(JSON.parse(edited.payload_json)).toEqual({ end_time: "11:00" });
    expect(await decryptField(edited.title_enc!, dek, "agenda_exceptions", edited.id, "title")).toBe(
      "Synthetic edited — amanhã",
    );
    expect(await decryptField(edited.location_enc!, dek, "agenda_exceptions", edited.id, "location")).toBe(
      "Synthetic room 2",
    );
    expect(await upsertAgendaException(env, member.id, { ...input, action: "cancel" })).toEqual(created);
    expect(await row(f.seriesId)).toMatchObject({
      id: first.id,
      action: "cancel",
      payload_json: "{}",
      title_enc: null,
      location_enc: null,
      enc: 0,
    });
    expect(await row(sibling.seriesId)).toEqual(siblingBefore);
    expect(await row(f.seriesId, "2026-09-20")).toEqual(nextBefore);
    expect(
      (
        await h.db
          .prepare("SELECT * FROM agenda_events WHERE source_id IN (?1,?2)")
          .bind(f.sourceId, sibling.sourceId)
          .all()
      ).results,
    ).toEqual(eventsBefore.results);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE series_id=?1 AND original_date=?2")
        .bind(f.seriesId, date)
        .first<{ n: number }>())!.n,
    ).toBe(1);
  });

  it.each([null, "", "   ", undefined])("preserves explicit/omitted location semantics for %s", async (location) => {
    const f = await fixture();
    const input = { series_id: f.seriesId, original_date: date, action: "modify" as const };
    await upsertAgendaException(env, owner.id, {
      ...input,
      payload: { title: "Synthetic prior", location: "Synthetic prior room" },
    });
    await upsertAgendaException(env, member.id, { ...input, payload: { location, start_time: null } });
    const stored = (await row(f.seriesId))!;
    expect(JSON.parse(stored.payload_json)).toEqual(
      location === null || location === "" ? { start_time: null, location: null } : { start_time: null },
    );
    expect(stored).toMatchObject({ title_enc: null, location_enc: null, enc: typeof location === "string" ? 1 : 0 });
  });

  it("returns not_found for missing series, strangers and revoked members without changing persisted data", async () => {
    const f = await fixture();
    const input = {
      series_id: f.seriesId,
      original_date: date,
      action: "modify" as const,
      payload: { title: "Synthetic private override" },
    };
    expect(await upsertAgendaException(env, owner.id, { ...input, series_id: crypto.randomUUID() })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await upsertAgendaException(env, stranger.id, input)).toEqual({ ok: false, error: "not_found" });
    expect(await row(f.seriesId)).toBeNull();
    await upsertAgendaException(env, member.id, input);
    const before = await row(f.seriesId);
    await h.db
      .prepare("DELETE FROM source_members WHERE source_id=?1 AND user_id=?2")
      .bind(f.sourceId, member.id)
      .run();
    for (const actorId of [stranger.id, member.id]) {
      expect(await upsertAgendaException(env, actorId, { ...input, action: "cancel", payload: undefined })).toEqual({
        ok: false,
        error: "not_found",
      });
      expect(await upsertAgendaException(env, actorId, { ...input, original_date: "2026-09-20" })).toEqual({
        ok: false,
        error: "not_found",
      });
    }
    expect(await row(f.seriesId)).toEqual(before);
    expect(await row(f.seriesId, "2026-09-20")).toBeNull();
  });

  it("counts all exceptions for the owner, admits existing upserts at the limit and isolates other owners", async () => {
    const fullOwner = await h.createUser("Synthetic full owner");
    const full = await fixture(fullOwner.id),
      target = await fixture(fullOwner.id),
      other = await fixture();
    const input = {
      series_id: target.seriesId,
      original_date: date,
      action: "modify" as const,
      payload: { title: "Synthetic before limit" },
    };
    const created = await upsertAgendaException(env, member.id, input);
    await h.db
      .prepare(
        `WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n < ?1)
       INSERT INTO agenda_exceptions(id,user_id,series_id,original_date,action,payload_json)
       SELECT ?2 || '-' || n, ?3, ?2, date('2030-01-01', '+' || n || ' days'), 'cancel', '{}' FROM nums`,
      )
      .bind(LIMITS.agendaExceptions - 1, full.seriesId, fullOwner.id)
      .run();
    expect(await upsertAgendaException(env, member.id, { ...input, original_date: "2026-09-20" })).toEqual({
      ok: false,
      error: "limit_reached",
    });
    expect(await upsertAgendaException(env, member.id, { ...input, payload: { title: "Synthetic at limit" } })).toEqual(
      created,
    );
    const edited = (await row(target.seriesId))!,
      dek = (await getOrCreateDek(h.db, env, fullOwner.id))!;
    expect(await decryptField(edited.title_enc!, dek, "agenda_exceptions", edited.id, "title")).toBe(
      "Synthetic at limit",
    );
    expect(await upsertAgendaException(env, member.id, { ...input, action: "cancel", payload: undefined })).toEqual(
      created,
    );
    expect(await row(target.seriesId, "2026-09-20")).toBeNull();
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id=?1")
        .bind(fullOwner.id)
        .first<{ n: number }>())!.n,
    ).toBe(LIMITS.agendaExceptions);
    expect(await upsertAgendaException(env, member.id, { ...input, series_id: other.seriesId })).toMatchObject({
      ok: true,
    });
    expect((await row(other.seriesId))!.user_id).toBe(owner.id);
  });

  it("preserves clear payloads when crypto is off and fails closed if an encrypted owner loses the KEK", async () => {
    const plainOwner = await h.createUser("Synthetic legacy owner"),
      f = await fixture(plainOwner.id);
    const plainEnv = { ...env, CONTENT_KEK: undefined };
    const input = { series_id: f.seriesId, original_date: date, action: "modify" as const };
    const payload = { title: "Synthetic clear title", location: "  Synthetic clear room  ", all_day: true };
    await upsertAgendaException(plainEnv, member.id, { ...input, payload });
    const clear = (await row(f.seriesId))!;
    expect(clear).toMatchObject({ enc: 0, title_enc: null, location_enc: null });
    expect(JSON.parse(clear.payload_json)).toEqual(payload);
    await upsertAgendaException(env, member.id, { ...input, payload });
    const encrypted = (await row(f.seriesId))!;
    expect(encrypted.id).toBe(clear.id);
    expect(encrypted.enc).toBe(1);
    // A deploy without the KEK is born in another isolate, without the DEK yet available in memory.
    __resetCryptoCachesForTests();
    await expect(
      upsertAgendaException(plainEnv, member.id, { ...input, payload: { title: "Synthetic rejected cleartext" } }),
    ).rejects.toThrow();
    expect(await row(f.seriesId)).toEqual(encrypted);
  });
});

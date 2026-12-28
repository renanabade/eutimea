import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { prepareAgendaEventCreate, toEvent, type EventRow } from "../worker/lib/agendaEvents";
import { getOrCreateDek } from "../worker/lib/contentCrypto";
import { LIMITS } from "../shared/limits";
import type { Env } from "../worker/env";

let h: Harness, env: Env, owner: TestUser, member: TestUser, stranger: TestUser, sourceId: string;
beforeAll(async () => {
  const CONTENT_KEK = randomBytes(32).toString("base64");
  h = await makeHarness({ CONTENT_KEK });
  env = { DB: h.db, CONTENT_KEK } as Env;
  owner = await h.createUser("Owner", { timeZone: "America/Sao_Paulo" });
  member = await h.createUser("Member", { timeZone: "Europe/Lisbon" });
  stranger = await h.createUser("Stranger");
  sourceId = (await h.request(owner.token, "POST", "/api/sources", { type: "calendar", title: "Agenda compartilhada" }))
    .json.source.id;
  await h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(sourceId, member.id).run();
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), member.id)
    .run();
});
afterAll(async () => {
  await h?.dispose();
});
const input = () => ({
  source_id: sourceId,
  title: "Evento sintético",
  date: "2026-09-10",
  start_time: "08:00",
  end_time: "09:00",
});
const raw = (id: string) => h.db.prepare("SELECT * FROM agenda_events WHERE id=?1").bind(id).first<EventRow>();
async function chat(args: Record<string, unknown>, requestId = crypto.randomUUID(), viewer_tz?: string) {
  let round = 0,
    seen: any;
  const response = await h.requestWithEnv(
    {
      AI: {
        run: async (_model: string, request: { messages: Array<{ role: string; content: string }> }) => {
          if (++round === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "create", function: { name: "create_event", arguments: JSON.stringify(args) } }],
                  },
                },
              ],
            };
          const message = request.messages.find((entry) => entry.role === "tool");
          if (message) seen = JSON.parse(message.content);
          return { choices: [{ message: { content: "Pedido processado.", tool_calls: [] } }] };
        },
      },
    },
    member.token,
    "POST",
    "/api/assistant/chat",
    {
      message: "crie o evento Evento sintético na Agenda compartilhada em 2026-09-10 às 08:00",
      request_id: requestId,
      viewer_tz,
    },
  );
  return { response, seen };
}

describe("shared agenda creation", () => {
  it("preserves absent viewer timezone and strips supplied times from chat all-day events", async () => {
    const noZone = await chat(input());
    expect(noZone.seen).toMatchObject({ ok: true, data: { created: true } });
    expect(await raw(noZone.seen.data.id)).toMatchObject({ time_zone: null, start_time: "08:00", end_time: "09:00" });
    const allDay = await chat({ ...input(), all_day: true }, crypto.randomUUID(), "Asia/Tokyo");
    expect(allDay.seen).toMatchObject({ ok: true, data: { created: true } });
    expect(await raw(allDay.seen.data.id)).toMatchObject({
      time_zone: null,
      start_time: null,
      end_time: null,
      all_day: 1,
    });
  });

  it("creates via the chat with owner encryption, actor receipt and repeat-safe persistence", async () => {
    const requestId = crypto.randomUUID();
    const first = await chat({ ...input(), source_id: "Agenda compartilhada" }, requestId, "Asia/Tokyo");
    expect(first.response.status).toBe(200);
    expect(first.seen).toMatchObject({ ok: true, data: { created: true } });
    const id = first.seen.data.id as string,
      stored = (await raw(id))!;
    expect(stored).toMatchObject({
      user_id: owner.id,
      source_id: sourceId,
      series_id: id,
      enc: 1,
      title: "",
      time_zone: "Asia/Tokyo",
    });
    const decoded = await toEvent(await getOrCreateDek(h.db, env, owner.id), stored);
    expect(decoded.title).toBe("Evento sintético");
    expect(
      await h.db.prepare("SELECT user_id,tool_name FROM assistant_mutations WHERE resource_id=?1").bind(id).first(),
    ).toEqual({ user_id: member.id, tool_name: "create_event" });
    const before = (await h.db
      .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE source_id=?1")
      .bind(sourceId)
      .first<{ n: number }>())!.n;
    expect(
      (await chat({ ...input(), source_id: "Agenda compartilhada" }, requestId, "Asia/Tokyo")).response.status,
    ).toBe(200);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE source_id=?1")
        .bind(sourceId)
        .first<{ n: number }>())!.n,
    ).toBe(before);
  });

  it("preserves API timezone, all-day and birthday normalization and optional assignment", async () => {
    const normal = await h.request(member.token, "POST", "/api/agenda/events", {
      ...input(),
      location: "  Local privado  ",
      assignee_id: owner.id,
      remind_days: 2,
    });
    expect(normal.status).toBe(201);
    expect(normal.json.event).toMatchObject({
      user_id: owner.id,
      time_zone: "Europe/Lisbon",
      location: "Local privado",
      assignee_id: owner.id,
      remind_days: 2,
    });
    const allDay = await h.request(member.token, "POST", "/api/agenda/events", {
      ...input(),
      all_day: true,
      time_zone: "Asia/Tokyo",
    });
    expect(allDay.json.event).toMatchObject({ all_day: true, time_zone: null, start_time: "08:00", end_time: "09:00" });
    const birthday = await h.request(member.token, "POST", "/api/agenda/events", {
      ...input(),
      event_kind: "birthday",
      birth_year: 2000,
      recurrence: { freq: "weekly" },
      tone: "urgente",
    });
    expect(birthday.status).toBe(201);
    expect(birthday.json.event).toMatchObject({
      all_day: true,
      start_time: null,
      end_time: null,
      time_zone: null,
      tone: null,
      birth_year: 2000,
      recurrence: { freq: "yearly" },
    });
    const explicit = await h.request(member.token, "POST", "/api/agenda/events", {
      ...input(),
      time_zone: "Asia/Tokyo",
    });
    expect(explicit.json.event.time_zone).toBe("Asia/Tokyo");
  });

  it("rejects inaccessible/wrong sources, unrelated assignees and unrelated task links", async () => {
    expect(await prepareAgendaEventCreate(env, stranger.id, input())).toEqual({ ok: false, error: "not_found" });
    const tasks = (await h.request(member.token, "POST", "/api/sources", { type: "tasks", title: "Member tasks" })).json
      .source.id;
    expect(await prepareAgendaEventCreate(env, member.id, { ...input(), source_id: tasks })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await prepareAgendaEventCreate(env, member.id, { ...input(), assignee_id: stranger.id })).toEqual({
      ok: false,
      error: "invalid_assignee",
    });
    expect(await prepareAgendaEventCreate(env, member.id, { ...input(), task_source_id: tasks })).toEqual({
      ok: false,
      error: "invalid_task_source",
    });
  });

  it("keeps event, assignment and receipt atomic on a failed receipt write", async () => {
    const prepared = await prepareAgendaEventCreate(env, member.id, { ...input(), assignee_id: member.id });
    if (!prepared.ok) throw new Error(prepared.error);
    await h.db
      .prepare(
        "CREATE TRIGGER agenda_receipt_failure BEFORE INSERT ON assistant_mutations BEGIN SELECT RAISE(ABORT, 'agenda_receipt_failure'); END",
      )
      .run();
    try {
      await expect(
        h.db.batch([
          ...prepared.statements,
          h.db
            .prepare(
              "INSERT INTO assistant_mutations(user_id,idempotency_key,tool_name,resource_id) VALUES(?1,?2,'create_event',?3)",
            )
            .bind(member.id, crypto.randomUUID(), prepared.id),
        ]),
      ).rejects.toThrow(/agenda_receipt_failure/);
      expect(await raw(prepared.id)).toBeNull();
      expect(
        await h.db.prepare("SELECT 1 FROM agenda_event_assignees WHERE event_id=?1").bind(prepared.id).first(),
      ).toBeNull();
      expect(
        await h.db.prepare("SELECT 1 FROM assistant_mutations WHERE resource_id=?1").bind(prepared.id).first(),
      ).toBeNull();
      const before = (
        await h.db.prepare("SELECT id FROM agenda_events WHERE source_id=?1 ORDER BY id").bind(sourceId).all()
      ).results;
      const failed = await chat(input());
      expect(failed.response.status).toBe(503);
      expect(
        (await h.db.prepare("SELECT id FROM agenda_events WHERE source_id=?1 ORDER BY id").bind(sourceId).all())
          .results,
      ).toEqual(before);
    } finally {
      await h.db.prepare("DROP TRIGGER agenda_receipt_failure").run();
    }
  });

  it("applies the owner's event quota to both HTTP and chat without recording false success", async () => {
    const fullOwner = await h.createUser("Full owner"),
      fullId = crypto.randomUUID();
    await h.db.batch([
      h.db
        .prepare("INSERT INTO sources(id,user_id,type,title) VALUES(?1,?2,'calendar','Full calendar')")
        .bind(fullId, fullOwner.id),
      h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(fullId, member.id),
    ]);
    await h.db
      .prepare(
        `WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<?1)
      INSERT INTO agenda_events(id,user_id,source_id,series_id,title,date) SELECT ?2||n,?3,?2,?2||n,'Synthetic','2026-09-10' FROM nums`,
      )
      .bind(LIMITS.agendaEvents, fullId, fullOwner.id)
      .run();
    const body = { ...input(), source_id: fullId };
    const api = await h.request(member.token, "POST", "/api/agenda/events", body);
    expect(api.status).toBe(422);
    expect(api.json).toEqual({ error: "limit_reached", limit: "agendaEvents" });
    const receiptsBefore = (
      await h.db
        .prepare("SELECT * FROM assistant_mutations WHERE user_id=?1 ORDER BY resource_id")
        .bind(member.id)
        .all()
    ).results;
    const tool = await chat(body);
    expect(tool.response.status).toBe(200);
    expect(tool.seen).toMatchObject({ ok: false, error: "limit_reached" });
    expect(
      (
        await h.db
          .prepare("SELECT * FROM assistant_mutations WHERE user_id=?1 ORDER BY resource_id")
          .bind(member.id)
          .all()
      ).results,
    ).toEqual(receiptsBefore);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id=?1")
        .bind(fullOwner.id)
        .first<{ n: number }>())!.n,
    ).toBe(LIMITS.agendaEvents);
  });
});

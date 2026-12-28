import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { prepareAgendaEventUpdate } from "../worker/lib/agendaEvents";
import type { Env } from "../worker/env";

let h: Harness, env: Env, owner: TestUser, member: TestUser, outsider: TestUser, sourceId: string;
beforeAll(async () => {
  const CONTENT_KEK = randomBytes(32).toString("base64");
  h = await makeHarness({ CONTENT_KEK });
  env = { DB: h.db, CONTENT_KEK } as Env;
  owner = await h.createUser("Owner");
  member = await h.createUser("Member");
  outsider = await h.createUser("Outsider");
  sourceId = (await h.request(owner.token, "POST", "/api/sources", { type: "calendar", title: "Synthetic calendar" }))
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
async function fixture(event_kind = "event") {
  const created = await h.request(member.token, "POST", "/api/agenda/events", {
    source_id: sourceId,
    title: "Reunião",
    location: "Local privado",
    date: "2026-09-06",
    start_time: "08:00",
    end_time: "09:00",
    event_kind,
    assignee_id: member.id,
    time_zone: "America/Sao_Paulo",
    remind_days: 1,
    recurrence: { freq: "weekly" },
  });
  expect(created.status).toBe(201);
  return created.json.event.id as string;
}
const raw = (id: string) => h.db.prepare("SELECT * FROM agenda_events WHERE id=?1").bind(id).first();
const patch = (id: string, body: unknown) => h.request(member.token, "PATCH", `/api/agenda/events/${id}`, body);
const assignment = (id: string) =>
  h.db.prepare("SELECT user_id FROM agenda_event_assignees WHERE event_id=?1").bind(id).first();

describe("shared agenda updates", () => {
  it("keeps encrypted omitted fields and explicitly clears nullable API fields", async () => {
    const id = await fixture(),
      before = await raw(id);
    const changed = await patch(id, { title: "Reunião revisada", date: "2026-09-07" });
    expect(changed.status).toBe(200);
    expect(changed.json.event).toMatchObject({
      title: "Reunião revisada",
      date: "2026-09-07",
      location: "Local privado",
      time_zone: "America/Sao_Paulo",
      assignee_id: member.id,
      remind_days: 1,
      recurrence: { freq: "weekly" },
    });
    expect(await raw(id)).toMatchObject({ user_id: owner.id, title: "", enc: 1, location_enc: before!.location_enc });
    const relocated = await patch(id, { location: "  Novo local  " });
    expect(relocated.json.event.location).toBe("Novo local");
    expect((await raw(id))!.location_enc).not.toBe(before!.location_enc);
    const cleared = await patch(id, {
      location: null,
      time_zone: null,
      remind_days: null,
      recurrence: null,
      assignee_id: null,
      start_time: null,
      end_time: null,
      task_source_id: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json.event).toMatchObject({
      title: "Reunião revisada",
      location: null,
      time_zone: null,
      remind_days: null,
      recurrence: null,
      assignee_id: null,
      start_time: null,
      end_time: null,
      task_source_id: null,
    });
    expect(await raw(id)).toMatchObject({ location: null, location_enc: null, recurrence_json: null });
    expect(await assignment(id)).toBeNull();
  });

  it("preserves birthday normalization in HTTP and ignored fields/no-op in narrow edits", async () => {
    const id = await fixture("birthday");
    await h.db
      .prepare(
        'UPDATE agenda_events SET updated_at=\'2000-01-01\',recurrence_json=\'{"freq":"yearly","until":"2030-01-01"}\' WHERE id=?1',
      )
      .bind(id)
      .run();
    const before = await raw(id);
    const unchanged = await prepareAgendaEventUpdate(
      env,
      member.id,
      id,
      { start_time: "10:00", all_day: false },
      { normalizeBirthday: false, skipEmpty: true },
    );
    expect(unchanged.ok).toBe(true);
    if (!unchanged.ok) throw new Error(unchanged.error);
    expect(unchanged.statements).toHaveLength(0);
    expect(await raw(id)).toEqual(before);
    const changed = await prepareAgendaEventUpdate(
      env,
      member.id,
      id,
      { date: "2026-09-08" },
      { normalizeBirthday: false, skipEmpty: true },
    );
    if (!changed.ok) throw new Error(changed.error);
    await h.db.batch(changed.statements);
    expect(await raw(id)).toMatchObject({
      date: "2026-09-08",
      recurrence_json: before!.recurrence_json,
      all_day: 1,
      start_time: null,
    });
    const normalized = await patch(id, {});
    expect(normalized.status).toBe(200);
    expect(normalized.json.event).toMatchObject({
      all_day: true,
      start_time: null,
      end_time: null,
      tone: null,
      recurrence: { freq: "yearly" },
    });
    const regular = await fixture();
    await h.db.prepare("UPDATE agenda_events SET updated_at='2000-01-01' WHERE id=?1").bind(regular).run();
    expect((await patch(regular, {})).status).toBe(200);
    expect((await raw(regular))!.updated_at).not.toBe("2000-01-01");
  });

  it("refuses unavailable events and invalid assignments/task links without changing the row", async () => {
    const id = await fixture(),
      before = await raw(id);
    for (const [actor, eventId] of [
      [outsider.id, id],
      [member.id, "missing"],
    ]) {
      expect(await prepareAgendaEventUpdate(env, actor!, eventId!, {}, { skipEmpty: true })).toEqual({
        ok: false,
        error: "not_found",
      });
    }
    for (const [body, error] of [
      [{ assignee_id: outsider.id }, "invalid_assignee"],
      [{ task_source_id: sourceId }, "invalid_task_source"],
    ] as const) {
      const result = await patch(id, body);
      expect(result.status).toBe(422);
      expect(result.json).toEqual({ error });
    }
    expect(await raw(id)).toEqual(before);
    expect(await assignment(id)).toEqual({ user_id: member.id });
  });

  it("rolls back encrypted title changes when reassignment fails", async () => {
    const id = await fixture(),
      before = await raw(id);
    const prepared = await prepareAgendaEventUpdate(env, member.id, id, {
      title: "Must roll back",
      assignee_id: owner.id,
    });
    if (!prepared.ok) throw new Error(prepared.error);
    await h.db
      .prepare(
        "CREATE TRIGGER agenda_assignment_failure BEFORE UPDATE ON agenda_event_assignees BEGIN SELECT RAISE(ABORT, 'agenda_assignment_failure'); END",
      )
      .run();
    try {
      await expect(h.db.batch(prepared.statements)).rejects.toThrow(/agenda_assignment_failure/);
      expect(await raw(id)).toEqual(before);
      expect(await assignment(id)).toEqual({ user_id: member.id });
    } finally {
      await h.db.prepare("DROP TRIGGER agenda_assignment_failure").run();
    }
  });

  it("validates task ownership and commits an assignee-only edit with the acting author", async () => {
    const id = await fixture();
    const ownTasks = (await h.request(owner.token, "POST", "/api/sources", { type: "tasks", title: "Owner tasks" }))
      .json.source.id;
    const memberTasks = (
      await h.request(member.token, "POST", "/api/sources", { type: "tasks", title: "Member tasks" })
    ).json.source.id;
    expect((await patch(id, { task_source_id: memberTasks })).json).toEqual({ error: "invalid_task_source" });
    expect((await patch(id, { task_source_id: ownTasks })).json.event.task_source_id).toBe(ownTasks);
    const assigned = await patch(id, { assignee_id: owner.id });
    expect(assigned.status).toBe(200);
    expect(assigned.json.event.assignee_id).toBe(owner.id);
    expect(
      await h.db.prepare("SELECT user_id,assigned_by FROM agenda_event_assignees WHERE event_id=?1").bind(id).first(),
    ).toEqual({ user_id: owner.id, assigned_by: member.id });
    expect((await raw(id))!.updated_at).toMatch(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect((await patch(id, { task_source_id: null })).json.event.task_source_id).toBeNull();
  });

  it.each(["event", "birthday"])(
    "edits an encrypted shared %s through the assistant and reports no-op accurately",
    async (eventKind) => {
      const id = await fixture(eventKind);
      const edits: Record<string, unknown>[] = [{ title: "Reunião revisada", date: "2026-09-07" }, {}];
      if (eventKind === "birthday") edits.push({ start_time: "10:00", all_day: false });
      for (const fields of edits) {
        let round = 0,
          seen: unknown;
        const before = await raw(id);
        const result = await h.requestWithEnv(
          {
            AI: {
              run: async (_model: string, input: { messages: Array<{ role: string; content: string }> }) => {
                if (++round === 1)
                  return {
                    choices: [
                      {
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: "edit",
                              function: {
                                name: "update_event",
                                arguments: JSON.stringify({ event_id: id, ...fields }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                  };
                const message = input.messages.find((entry) => entry.role === "tool");
                if (message) seen = JSON.parse(message.content);
                return { choices: [{ message: { content: "Pedido processado.", tool_calls: [] } }] };
              },
            },
          },
          member.token,
          "POST",
          "/api/assistant/chat",
          {
            message: "mude o evento Reunião para 2026-09-07 com o título Reunião revisada",
            request_id: crypto.randomUUID(),
          },
        );
        expect(result.status).toBe(200);
        expect(result.json.receipt).toMatchObject({ outcome: "complete", succeeded: 1, failed: 0 });
        expect(seen).toMatchObject({ ok: true, data: { id, updated: "title" in fields } });
        if (!("title" in fields)) expect(await raw(id)).toEqual(before);
      }
      const read = await patch(id, {});
      expect(read.json.event).toMatchObject({
        title: "Reunião revisada",
        date: "2026-09-07",
        location: "Local privado",
        assignee_id: member.id,
        user_id: owner.id,
      });
    },
  );
});

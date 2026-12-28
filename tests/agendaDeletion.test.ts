import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { deleteAgendaEvent } from "../worker/lib/agendaEvents";

let h: Harness, owner: TestUser, member: TestUser, outsider: TestUser;
beforeAll(async () => {
  h = await makeHarness();
  owner = await h.createUser("Agenda owner");
  member = await h.createUser("Agenda member");
  outsider = await h.createUser("Agenda outsider");
});
afterAll(async () => {
  await h?.dispose();
});

async function fixture() {
  const id = crypto.randomUUID(),
    sourceId = crypto.randomUUID();
  await h.db.batch([
    h.db
      .prepare(
        "INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'calendar','Synthetic agenda','{}',0)",
      )
      .bind(sourceId, owner.id),
    h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(sourceId, member.id),
    h.db
      .prepare(
        "INSERT INTO agenda_events(id,user_id,source_id,series_id,title,date,recurrence_json) VALUES(?1,?2,?3,?1,'Synthetic event','2026-09-06','{\"freq\":\"weekly\"}')",
      )
      .bind(id, owner.id, sourceId),
    h.db
      .prepare(
        "INSERT INTO agenda_exceptions(id,user_id,series_id,original_date,action,payload_json) VALUES(?1,?2,?1,'2026-09-13','cancel','{}')",
      )
      .bind(id, owner.id),
    h.db
      .prepare(
        "INSERT INTO google_calendar_event_links(user_id,source_id,agenda_event_id,google_event_id) VALUES(?1,?2,?3,?3)",
      )
      .bind(owner.id, sourceId, id),
    h.db
      .prepare("INSERT INTO agenda_event_assignees(event_id,source_id,user_id,assigned_by) VALUES(?1,?2,?3,?4)")
      .bind(id, sourceId, member.id, owner.id),
  ]);
  return { id, sourceId };
}
async function state(id: string) {
  const [event, exception, link, assignment] = await h.db.batch([
    h.db.prepare("SELECT * FROM agenda_events WHERE id=?1").bind(id),
    h.db.prepare("SELECT * FROM agenda_exceptions WHERE series_id=?1").bind(id),
    h.db
      .prepare("SELECT * FROM google_calendar_event_links WHERE google_event_id=?1 AND user_id=?2")
      .bind(id, owner.id),
    h.db.prepare("SELECT * FROM agenda_event_assignees WHERE event_id=?1").bind(id),
  ]);
  return { event: event!.results, exception: exception!.results, link: link!.results, assignment: assignment!.results };
}

describe("shared agenda deletion", () => {
  it.each([null, "separate-series"])("resolves the exception key for series_id=%s", async (seriesId) => {
    const f = await fixture();
    await h.db.batch([
      h.db.prepare("UPDATE agenda_events SET series_id=?1 WHERE id=?2").bind(seriesId, f.id),
      h.db.prepare("UPDATE agenda_exceptions SET series_id=?1 WHERE id=?2").bind(seriesId ?? f.id, f.id),
    ]);
    expect(await deleteAgendaEvent(h.db, owner.id, f.id)).toEqual({ ok: true });
    expect(await h.db.prepare("SELECT 1 FROM agenda_exceptions WHERE id=?1").bind(f.id).first()).toBeNull();
    expect((await state(f.id)).event).toEqual([]);
    expect((await state(f.id)).link[0]!.agenda_event_id).toBeNull();
  });

  it("preserves access, Google tombstones, cascades, neighboring series and adapter responses", async () => {
    const deleted = await fixture(),
      kept = await fixture(),
      keptBefore = await state(kept.id);
    expect(await deleteAgendaEvent(h.db, outsider.id, deleted.id)).toEqual({ ok: false, error: "not_found" });
    expect((await h.request(outsider.token, "DELETE", `/api/agenda/events/${deleted.id}`)).status).toBe(404);
    expect((await state(deleted.id)).event).toHaveLength(1);
    expect(await deleteAgendaEvent(h.db, member.id, deleted.id)).toEqual({ ok: true });
    const after = await state(deleted.id);
    expect(after).toMatchObject({ event: [], exception: [], assignment: [] });
    expect(after.link).toHaveLength(1);
    expect(after.link[0]).toMatchObject({
      user_id: owner.id,
      source_id: deleted.sourceId,
      agenda_event_id: null,
      google_event_id: deleted.id,
    });
    expect(after.link[0]!.local_deleted_at).toEqual(expect.any(String));
    expect(await state(kept.id)).toEqual(keptBefore);
    expect(await deleteAgendaEvent(h.db, owner.id, deleted.id)).toEqual({ ok: false, error: "not_found" });
    const api = await h.request(member.token, "DELETE", `/api/agenda/events/${kept.id}`);
    expect(api.status).toBe(200);
    expect(api.json).toEqual({ deleted: true });
    expect((await state(kept.id)).event).toEqual([]);
    expect((await state(kept.id)).link[0]!.local_deleted_at).toEqual(expect.any(String));
    const revoked = await fixture();
    await h.db
      .prepare("DELETE FROM source_members WHERE source_id=?1 AND user_id=?2")
      .bind(revoked.sourceId, member.id)
      .run();
    const beforeRevoke = await state(revoked.id);
    expect(await deleteAgendaEvent(h.db, member.id, revoked.id)).toEqual({ ok: false, error: "not_found" });
    expect(await state(revoked.id)).toEqual(beforeRevoke);
  });

  it("rolls back both tombstone and exception deletion if deleting the event fails", async () => {
    const f = await fixture(),
      before = await state(f.id);
    await h.db
      .prepare(
        "CREATE TRIGGER agenda_delete_failure BEFORE DELETE ON agenda_events BEGIN SELECT RAISE(ABORT, 'agenda_delete_failure'); END",
      )
      .run();
    try {
      await expect(deleteAgendaEvent(h.db, member.id, f.id)).rejects.toThrow(/agenda_delete_failure/);
      expect(await state(f.id)).toEqual(before);
    } finally {
      await h.db.prepare("DROP TRIGGER agenda_delete_failure").run();
    }
    expect(await deleteAgendaEvent(h.db, owner.id, f.id)).toEqual({ ok: true });
    expect((await state(f.id)).event).toEqual([]);
  });
});

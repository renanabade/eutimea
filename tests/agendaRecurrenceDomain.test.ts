import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stopAgendaRecurrence } from "../worker/lib/agendaRecurrence";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness, owner: TestUser, member: TestUser, stranger: TestUser;
beforeAll(async () => {
  h = await makeHarness();
  owner = await h.createUser("Synthetic recurrence owner");
  member = await h.createUser("Synthetic recurrence member");
  stranger = await h.createUser("Synthetic recurrence stranger");
});
afterAll(async () => {
  await h?.dispose();
});

async function fixture(recurrence: Record<string, unknown> | null = { freq: "weekly" }, date = "2026-01-01") {
  const id = crypto.randomUUID(),
    sourceId = crypto.randomUUID(),
    seriesId = crypto.randomUUID();
  await h.db.batch([
    h.db
      .prepare(
        "INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'calendar','Synthetic calendar','{}',0)",
      )
      .bind(sourceId, owner.id),
    h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(sourceId, member.id),
    h.db
      .prepare(
        "INSERT INTO agenda_events(id,user_id,source_id,series_id,title,date,recurrence_json,payload_json) VALUES(?1,?2,?3,?4,'Synthetic event',?5,?6,'{\"location\":\"Synthetic room\"}')",
      )
      .bind(id, owner.id, sourceId, seriesId, date, recurrence === null ? null : JSON.stringify(recurrence)),
    h.db
      .prepare(
        "INSERT INTO agenda_exceptions(id,user_id,series_id,original_date,action,payload_json) VALUES(?1,?2,?3,'2026-09-13','cancel','{}')",
      )
      .bind(id, owner.id, seriesId),
    h.db
      .prepare(
        "INSERT INTO google_calendar_event_links(user_id,source_id,agenda_event_id,google_event_id) VALUES(?1,?2,?3,?3)",
      )
      .bind(owner.id, sourceId, id),
    h.db
      .prepare("INSERT INTO agenda_event_assignees(event_id,source_id,user_id,assigned_by) VALUES(?1,?2,?3,?4)")
      .bind(id, sourceId, member.id, owner.id),
  ]);
  return { id, sourceId, seriesId };
}

async function state(id: string) {
  const [event, exceptions, links, assignees] = await h.db.batch([
    h.db.prepare("SELECT * FROM agenda_events WHERE id=?1").bind(id),
    h.db.prepare("SELECT * FROM agenda_exceptions WHERE id=?1").bind(id),
    h.db
      .prepare("SELECT * FROM google_calendar_event_links WHERE google_event_id=?1 AND user_id=?2")
      .bind(id, owner.id),
    h.db.prepare("SELECT * FROM agenda_event_assignees WHERE event_id=?1").bind(id),
  ]);
  return {
    event: event!.results,
    exceptions: exceptions!.results,
    links: links!.results,
    assignees: assignees!.results,
  };
}

async function recurrenceOf(id: string) {
  const row = await h.db
    .prepare("SELECT recurrence_json FROM agenda_events WHERE id=?1")
    .bind(id)
    .first<{ recurrence_json: string }>();
  return JSON.parse(row!.recurrence_json);
}

describe("stopAgendaRecurrence · synthetic D1", () => {
  it("keeps earlier occurrences when another edit moves the start before a pending full deletion", async () => {
    const f = await fixture(),
      before = await state(f.id);
    let moved = false;
    const db = {
      prepare: (sql: string) => h.db.prepare(sql),
      async batch(statements: D1PreparedStatement[]) {
        if (!moved) {
          moved = true;
          await h.db.prepare("UPDATE agenda_events SET date='2025-12-01' WHERE id=?1").bind(f.id).run();
        }
        return h.db.batch(statements);
      },
    } as D1Database;
    expect(await stopAgendaRecurrence(db, member.id, f.id, "2026-01-01")).toEqual({
      ok: true,
      data: { id: f.id, stopped_from: "2026-01-01" },
    });
    const after = await state(f.id);
    expect(after.event).toHaveLength(1);
    expect(after.event[0]).toMatchObject({ date: "2025-12-01" });
    expect(await recurrenceOf(f.id)).toEqual({ freq: "weekly", until: "2025-12-31" });
    expect(after.exceptions).toEqual(before.exceptions);
    expect(after.links).toEqual(before.links);
    expect(after.assignees).toEqual(before.assignees);
  });

  it.each(["edit", "delete"])("does not claim success after repeated concurrent %s", async (change) => {
    const f = await fixture();
    let writes = 0;
    const db = {
      prepare(sql: string) {
        const statement = h.db.prepare(sql);
        if (!sql.startsWith("UPDATE agenda_events SET recurrence_json")) return statement;
        return {
          bind(...values: unknown[]) {
            const bound = statement.bind(...values);
            return {
              async run() {
                writes++;
                if (change === "delete") await h.db.prepare("DELETE FROM agenda_events WHERE id=?1").bind(f.id).run();
                else
                  await h.db
                    .prepare("UPDATE agenda_events SET recurrence_json=?1 WHERE id=?2")
                    .bind(JSON.stringify({ freq: "weekly", until: "2026-02-01", edit: writes }), f.id)
                    .run();
                return bound.run();
              },
            };
          },
        };
      },
    } as D1Database;
    expect(await stopAgendaRecurrence(db, member.id, f.id, "2026-06-01")).toEqual({
      ok: false,
      error: change === "delete" ? "not_found" : "conflict",
    });
    expect(writes).toBe(change === "delete" ? 1 : 3);
    if (change === "edit") expect(await recurrenceOf(f.id)).toEqual({ freq: "weekly", until: "2026-02-01", edit: 3 });
  });

  it("rereads a concurrent change instead of extending its earlier end or losing fields", async () => {
    const f = await fixture();
    let intercepted = false;
    const concurrent = { freq: "weekly", until: "2026-02-01", extension: "Concurrent edit" };
    const db = {
      prepare(sql: string) {
        const statement = h.db.prepare(sql);
        if (!sql.startsWith("UPDATE agenda_events SET recurrence_json")) return statement;
        return {
          bind(...values: unknown[]) {
            const bound = statement.bind(...values);
            return {
              async run() {
                if (!intercepted) {
                  intercepted = true;
                  await h.db
                    .prepare("UPDATE agenda_events SET recurrence_json=?1 WHERE id=?2")
                    .bind(JSON.stringify(concurrent), f.id)
                    .run();
                }
                return bound.run();
              },
            };
          },
        };
      },
    } as D1Database;
    expect(await stopAgendaRecurrence(db, member.id, f.id, "2026-06-01")).toEqual({
      ok: true,
      data: { id: f.id, stopped_from: "2026-06-01" },
    });
    expect(await recurrenceOf(f.id)).toEqual(concurrent);
  });

  it("never extends an existing end, preserves the entire payload and lets members stop the owner's series", async () => {
    const recurrence = {
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 4],
      count: 20,
      until: "2026-02-28",
      extension: { label: "Synthetic", values: [1, 2] },
    };
    const f = await fixture(recurrence),
      neighbor = await fixture();
    const before = await state(f.id),
      neighborBefore = await state(neighbor.id);
    for (const from of ["2026-06-01", "2026-03-01"]) {
      expect(await stopAgendaRecurrence(h.db, member.id, f.id, from)).toEqual({
        ok: true,
        data: { id: f.id, stopped_from: from },
      });
      expect(await recurrenceOf(f.id)).toEqual(recurrence);
    }
    for (const from of ["2026-02-01", "2026-02-01", "2026-05-01"]) {
      expect(await stopAgendaRecurrence(h.db, owner.id, f.id, from)).toEqual({
        ok: true,
        data: { id: f.id, stopped_from: from },
      });
      expect(await recurrenceOf(f.id)).toEqual({ ...recurrence, until: "2026-01-31" });
    }
    const after = await state(f.id);
    expect(after.event[0]).toMatchObject({
      user_id: owner.id,
      source_id: f.sourceId,
      payload_json: '{"location":"Synthetic room"}',
    });
    expect(after.exceptions).toEqual(before.exceptions);
    expect(after.links).toEqual(before.links);
    expect(after.assignees).toEqual(before.assignees);
    expect(await state(neighbor.id)).toEqual(neighborBefore);
  });

  it.each(["2026-01-01", "2025-12-31"])(
    "deletes from %s at/before the first occurrence, including exceptions and Google tombstone",
    async (from) => {
      const f = await fixture(),
        neighbor = await fixture(),
        neighborBefore = await state(neighbor.id);
      expect(await stopAgendaRecurrence(h.db, member.id, f.id, from)).toEqual({
        ok: true,
        data: { id: f.id, deleted: true },
      });
      const after = await state(f.id);
      expect(after).toMatchObject({ event: [], exceptions: [], assignees: [] });
      expect(after.links).toEqual([
        expect.objectContaining({
          user_id: owner.id,
          source_id: f.sourceId,
          agenda_event_id: null,
          google_event_id: f.id,
          local_deleted_at: expect.any(String),
        }),
      ]);
      expect(await state(neighbor.id)).toEqual(neighborBefore);
      expect(await stopAgendaRecurrence(h.db, owner.id, f.id, from)).toEqual({ ok: false, error: "not_found" });
    },
  );

  it("rejects strangers, removed members and missing events without changing data", async () => {
    const f = await fixture(),
      before = await state(f.id);
    await h.db
      .prepare("DELETE FROM source_members WHERE source_id=?1 AND user_id=?2")
      .bind(f.sourceId, member.id)
      .run();
    for (const actor of [stranger.id, member.id]) {
      for (const from of ["2026-01-01", "2026-02-01"]) {
        expect(await stopAgendaRecurrence(h.db, actor, f.id, from)).toEqual({ ok: false, error: "not_found" });
      }
    }
    expect(await stopAgendaRecurrence(h.db, owner.id, crypto.randomUUID(), "2026-02-01")).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await state(f.id)).toEqual(before);
  });

  it("returns not_recurring only to authorized actors and never deletes a non-recurring event", async () => {
    const f = await fixture(null),
      before = await state(f.id);
    for (const actor of [owner.id, member.id]) {
      expect(await stopAgendaRecurrence(h.db, actor, f.id, "2026-01-01")).toEqual({
        ok: false,
        error: "not_recurring",
      });
    }
    expect(await stopAgendaRecurrence(h.db, stranger.id, f.id, "2026-01-01")).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await state(f.id)).toEqual(before);
  });

  it.each([
    ["2027-01-01", "2026-12-31"],
    ["2026-03-01", "2026-02-28"],
    ["2028-03-01", "2028-02-29"],
    ["2026-05-01", "2026-04-30"],
  ])("stops from %s at the calendar day %s", async (from, until) => {
    const f = await fixture();
    expect(await stopAgendaRecurrence(h.db, owner.id, f.id, from)).toEqual({
      ok: true,
      data: { id: f.id, stopped_from: from },
    });
    expect(await recurrenceOf(f.id)).toEqual({ freq: "weekly", until });
  });

  it("rolls back Google and exceptions when deletion of the first occurrence fails", async () => {
    const f = await fixture(),
      before = await state(f.id);
    await h.db
      .prepare(
        "CREATE TRIGGER recurrence_delete_failure BEFORE DELETE ON agenda_events BEGIN SELECT RAISE(ABORT, 'recurrence_delete_failure'); END",
      )
      .run();
    try {
      await expect(stopAgendaRecurrence(h.db, member.id, f.id, "2026-01-01")).rejects.toThrow(
        /recurrence_delete_failure/,
      );
      expect(await state(f.id)).toEqual(before);
    } finally {
      await h.db.prepare("DROP TRIGGER recurrence_delete_failure").run();
    }
  });
});

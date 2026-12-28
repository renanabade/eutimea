import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

describe("offline protocol of the Calendar", () => {
  let h: Harness;

  it("syncs an event preserving time zone, recurrence, conflict and retry", async () => {
    h = await makeHarness();
    const user = await h.createUser("Agenda sync", { timeZone: "America/Sao_Paulo" });
    const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    const sourceId = source.json.source.id as string;
    const headers = { "X-Agenda-Account": user.id };

    const initial = await h.request(user.token, "POST", "/api/agenda/sync/pull", { after: 0, limit: 100 }, headers);
    expect(initial.status).toBe(200);
    expect(initial.json.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resource: "source", id: sourceId, source_id: sourceId, deleted: false }),
      ]),
    );

    const eventId = randomUUID();
    const create = {
      type: "event.create",
      operation_id: randomUUID(),
      id: eventId,
      source_id: sourceId,
      base_version: null,
      data: {
        source_id: sourceId,
        title: "Consulta",
        date: "2026-09-21",
        start_time: "09:00",
        end_time: "10:00",
        time_zone: "America/Sao_Paulo",
        recurrence: { freq: "weekly", until: "2026-10-05" },
      },
    };
    const applied = await h.request(user.token, "POST", "/api/agenda/sync/push", create, headers);
    expect(applied.status).toBe(200);
    expect(applied.json).toMatchObject({ status: "applied", resource: "event", id: eventId, duplicate: false });
    expect((await h.request(user.token, "POST", "/api/agenda/sync/push", create, headers)).json).toMatchObject({
      status: "applied",
      id: eventId,
      duplicate: true,
    });

    const pulled = await h.request(user.token, "POST", "/api/agenda/sync/pull", { after: 0, limit: 100 }, headers);
    const event = pulled.json.documents.find((doc: any) => doc.resource === "event" && doc.id === eventId);
    expect(event).toMatchObject({
      deleted: false,
      data: { title: "Consulta", time_zone: "America/Sao_Paulo", recurrence: { freq: "weekly", until: "2026-10-05" } },
    });

    const stale = await h.request(
      user.token,
      "POST",
      "/api/agenda/sync/push",
      {
        type: "event.update",
        operation_id: randomUUID(),
        id: eventId,
        source_id: sourceId,
        base_version: event.version - 1,
        data: { title: "Título antigo" },
      },
      headers,
    );
    expect(stale.json).toMatchObject({ status: "conflict", current: { id: eventId, data: { title: "Consulta" } } });

    const updated = await h.request(
      user.token,
      "POST",
      "/api/agenda/sync/push",
      {
        type: "event.update",
        operation_id: randomUUID(),
        id: eventId,
        source_id: sourceId,
        base_version: event.version,
        data: { title: "Consulta ajustada" },
      },
      headers,
    );
    expect(updated.json).toMatchObject({ status: "applied", resource: "event", id: eventId });

    const exceptionId = randomUUID();
    const exception = await h.request(
      user.token,
      "POST",
      "/api/agenda/sync/push",
      {
        type: "exception.upsert",
        operation_id: randomUUID(),
        id: exceptionId,
        source_id: sourceId,
        base_version: null,
        data: {
          series_id: eventId,
          original_date: "2026-09-28",
          action: "modify",
          payload: { title: "Consulta remarcada", start_time: "11:00" },
        },
      },
      headers,
    );
    expect(exception.json).toMatchObject({ status: "applied", resource: "exception", id: exceptionId });

    const stopped = await h.request(
      user.token,
      "POST",
      "/api/agenda/sync/push",
      {
        type: "recurrence.stop",
        operation_id: randomUUID(),
        id: eventId,
        source_id: sourceId,
        base_version: updated.json.version,
        data: { from_date: "2026-10-01" },
      },
      headers,
    );
    expect(stopped.json).toMatchObject({ status: "applied", resource: "event", id: eventId });

    const withException = await h.request(
      user.token,
      "POST",
      "/api/agenda/sync/pull",
      { after: 0, limit: 100 },
      headers,
    );
    const exceptionDoc = withException.json.documents.find(
      (doc: any) => doc.resource === "exception" && doc.id === exceptionId,
    );
    expect(exceptionDoc).toMatchObject({
      deleted: false,
      data: { series_id: eventId, original_date: "2026-09-28", payload: { title: "Consulta remarcada" } },
    });

    expect(
      (
        await h.request(
          user.token,
          "POST",
          "/api/agenda/sync/push",
          {
            type: "exception.delete",
            operation_id: randomUUID(),
            id: exceptionId,
            source_id: sourceId,
            base_version: exceptionDoc.version,
            data: { series_id: eventId, original_date: "2026-09-28" },
          },
          headers,
        )
      ).json,
    ).toMatchObject({ status: "applied", resource: "exception", id: exceptionId });
    expect(
      (
        await h.request(
          user.token,
          "POST",
          "/api/agenda/sync/push",
          {
            type: "event.delete",
            operation_id: randomUUID(),
            id: eventId,
            source_id: sourceId,
            base_version: stopped.json.version,
          },
          headers,
        )
      ).json,
    ).toMatchObject({ status: "applied", resource: "event", id: eventId });
  }, 30_000);

  it("removes incremental access after revocation without exposing events", async () => {
    const owner = await h.createUser("Agenda owner");
    const member = await h.createUser("Agenda member");
    const source = await h.request(owner.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda compartilhada",
    });
    const sourceId = source.json.source.id as string;
    await h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(sourceId, member.id).run();
    const eventId = randomUUID();
    const operation = {
      type: "event.create",
      operation_id: randomUUID(),
      id: eventId,
      source_id: sourceId,
      base_version: null,
      data: { source_id: sourceId, title: "Privado", date: "2026-09-22", all_day: true },
    };
    expect(
      (await h.request(owner.token, "POST", "/api/agenda/sync/push", operation, { "X-Agenda-Account": owner.id }))
        .status,
    ).toBe(200);
    const visible = await h.request(
      member.token,
      "POST",
      "/api/agenda/sync/pull",
      { after: 0, limit: 100 },
      { "X-Agenda-Account": member.id },
    );
    expect(visible.json.documents.some((doc: any) => doc.id === eventId)).toBe(true);

    await h.db.prepare("DELETE FROM source_members WHERE source_id=?1 AND user_id=?2").bind(sourceId, member.id).run();
    const revoked = await h.request(
      member.token,
      "POST",
      "/api/agenda/sync/pull",
      { after: 0, limit: 100 },
      { "X-Agenda-Account": member.id },
    );
    expect(revoked.json.accessible_source_ids).not.toContain(sourceId);
    expect(revoked.json.documents.some((doc: any) => doc.source_id === sourceId)).toBe(false);
    expect(
      (
        await h.request(
          member.token,
          "POST",
          "/api/agenda/sync/push",
          { ...operation, operation_id: randomUUID() },
          { "X-Agenda-Account": member.id },
        )
      ).status,
    ).toBe(404);
  }, 30_000);

  afterAll(async () => {
    await h?.dispose();
  });
});

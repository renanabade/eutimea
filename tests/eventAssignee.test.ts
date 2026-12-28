import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

describe("responsável opcional por evento compartilhado", () => {
  it("aceita dono/participante, aparece para ambos e some quando a pessoa sai", async () => {
    const owner = await h.createUser("Dona");
    const member = await h.createUser("Bia");
    const stranger = await h.createUser("Fora");
    const source = await h.request(owner.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    const sourceId = source.json.source.id as string;
    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`, {});
    await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {});

    const invalid = await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Não pode",
      date: "2026-08-12",
      assignee_id: stranger.id,
    });
    expect(invalid.status).toBe(422);
    expect(invalid.json.error).toBe("invalid_assignee");

    const created = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Consulta",
      date: "2026-08-12",
      assignee_id: member.id,
    });
    expect(created.status).toBe(201);
    expect(created.json.event.assignee_id).toBe(member.id);
    const eventId = created.json.event.id as string;

    for (const token of [owner.token, member.token]) {
      const agenda = await h.request(token, "GET", `/api/agenda?source_id=${sourceId}&from=2026-08-12&to=2026-08-12`);
      expect(agenda.status).toBe(200);
      expect(agenda.json.occurrences[0].assignee_id).toBe(member.id);
    }

    const reassigned = await h.request(owner.token, "PATCH", `/api/agenda/events/${eventId}`, {
      assignee_id: owner.id,
    });
    expect(reassigned.status).toBe(200);
    expect(reassigned.json.event.assignee_id).toBe(owner.id);
    const cleared = await h.request(member.token, "PATCH", `/api/agenda/events/${eventId}`, { assignee_id: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json.event.assignee_id).toBeNull();

    await h.request(owner.token, "PATCH", `/api/agenda/events/${eventId}`, { assignee_id: member.id });
    expect((await h.request(owner.token, "DELETE", `/api/sources/${sourceId}/members/${member.id}`)).status).toBe(200);
    const assignment = await h.db
      .prepare("SELECT 1 FROM agenda_event_assignees WHERE event_id = ?1")
      .bind(eventId)
      .first();
    expect(assignment).toBeNull();
  });
});

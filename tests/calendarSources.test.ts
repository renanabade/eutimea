import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

describe("multiple calendars", () => {
  it("creates independent calendars and keeps the events in the correct source_id", async () => {
    const user = await h.createUser("Duas agendas");
    const personal = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Pessoal",
      color: "var(--cat-1)",
      category_ids: [],
    });
    const work = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Trabalho",
      color: "var(--cat-2)",
      category_ids: [],
    });

    expect(personal.status).toBe(201);
    expect(work.status).toBe(201);
    expect(work.json.source.id).not.toBe(personal.json.source.id);

    for (const [sourceId, title] of [
      [personal.json.source.id, "Dentista"],
      [work.json.source.id, "Reunião"],
    ]) {
      const event = await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: sourceId,
        title,
        date: "2026-08-10",
        all_day: true,
      });
      expect(event.status).toBe(201);
      expect(event.json.event.source_id).toBe(sourceId);
    }

    const personalEvents = await h.request(
      user.token,
      "GET",
      `/api/agenda?source_id=${personal.json.source.id}&from=2026-08-10&to=2026-08-10`,
    );
    const workEvents = await h.request(
      user.token,
      "GET",
      `/api/agenda?source_id=${work.json.source.id}&from=2026-08-10&to=2026-08-10`,
    );
    expect(personalEvents.json.occurrences.map((item: { title: string }) => item.title)).toEqual(["Dentista"]);
    expect(workEvents.json.occurrences.map((item: { title: string }) => item.title)).toEqual(["Reunião"]);
  });

  it("deleting a calendar clears its events without touching the others", async () => {
    const user = await h.createUser("Limpeza de agenda");
    const first = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Antigo" });
    const second = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Fica" });
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: first.json.source.id,
      title: "Sai",
      date: "2026-08-10",
      recurrence: { freq: "weekly" },
    });
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: second.json.source.id,
      title: "Fica",
      date: "2026-08-10",
    });

    expect((await h.request(user.token, "DELETE", `/api/sources/${first.json.source.id}`)).status).toBe(200);
    const firstCount = await h.db
      .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE source_id = ?1")
      .bind(first.json.source.id)
      .first<{ n: number }>();
    const secondCount = await h.db
      .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE source_id = ?1")
      .bind(second.json.source.id)
      .first<{ n: number }>();
    expect(firstCount?.n).toBe(0);
    expect(secondCount?.n).toBe(1);
  });

  it("stores location and links a task list without creating parallel state", async () => {
    const user = await h.createUser("Evento com contexto");
    const stranger = await h.createUser("Outra conta");
    const calendar = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    const tasks = await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Preparativos" });
    const otherTasks = await h.request(stranger.token, "POST", "/api/sources", { type: "tasks", title: "Privada" });

    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: calendar.json.source.id,
      title: "Festa",
      location: "Salão do prédio",
      task_source_id: tasks.json.source.id,
      date: "2026-08-20",
    });
    expect(created.status).toBe(201);
    expect(created.json.event.location).toBe("Salão do prédio");
    expect(created.json.event.task_source_id).toBe(tasks.json.source.id);

    const occurrences = await h.request(
      user.token,
      "GET",
      `/api/agenda?source_id=${calendar.json.source.id}&from=2026-08-20&to=2026-08-20`,
    );
    expect(occurrences.json.occurrences[0]).toMatchObject({
      location: "Salão do prédio",
      task_source_id: tasks.json.source.id,
    });

    const forbiddenLink = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: calendar.json.source.id,
      title: "Não pode ligar",
      task_source_id: otherTasks.json.source.id,
      date: "2026-08-21",
    });
    expect(forbiddenLink.status).toBe(422);
    expect(forbiddenLink.json.error).toBe("invalid_task_source");

    await h.request(user.token, "DELETE", `/api/sources/${tasks.json.source.id}`);
    const row = await h.db
      .prepare("SELECT task_source_id FROM agenda_events WHERE id = ?1")
      .bind(created.json.event.id)
      .first<{ task_source_id: string | null }>();
    expect(row?.task_source_id).toBeNull();
  });
});

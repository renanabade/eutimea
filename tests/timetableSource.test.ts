import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

describe("Timetable source · API, D1 and access", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("persists structure in config, encrypts personal text and rebuilds the same timetable on read", async () => {
    const owner = await h.createUser("Grade livre");
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "timetable",
      title: "Turnos",
      config: { timetable: [] },
    });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;
    const marker = "ZZ-Plantão-reservado-81c";

    const changed = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}/timetable-config`, {
      op: "add_slot",
      slot: { id: "g1", weekday: 2, start: "08:00", end: "12:00", label: marker, detail: "Unidade norte" },
    });
    expect(changed.status).toBe(200);
    expect(changed.json.config.timetable[0].label).toBe(marker);

    const stored = await h.db
      .prepare(
        "SELECT config_json, planner_conv, planner_enc, planner_text_json, planner_text_enc FROM sources WHERE id = ?1",
      )
      .bind(sourceId)
      .first<{
        config_json: string;
        planner_conv: number;
        planner_enc: number;
        planner_text_json: string | null;
        planner_text_enc: string | null;
      }>();
    expect(stored).toMatchObject({ planner_conv: 1, planner_enc: 1, planner_text_json: null });
    expect(stored?.config_json).not.toContain(marker);
    expect(stored?.planner_text_enc).toBeTruthy();

    const read = await h.request(owner.token, "GET", "/api/sources?include_retired=1");
    const source = (read.json.sources as any[]).find((entry) => entry.id === sourceId);
    expect(source.config.timetable).toEqual([
      { id: "g1", weekday: 2, start: "08:00", end: "12:00", label: marker, detail: "Unidade norte" },
    ]);

    const broad = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}`, { config: source.config });
    expect(broad).toMatchObject({ status: 422, json: { error: "narrow_mutation_required" } });
  });

  it("persists a 14-day timetable and keeps the days separate", async () => {
    const owner = await h.createUser("Grade quinzenal");
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "timetable",
      title: "Quinzena",
      config: { timetable: [] },
    });
    const sourceId = created.json.source.id as string;
    const cycle = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}/timetable-config`, {
      op: "set_cycle",
      days: 14,
      anchor: "2026-08-24",
    });
    expect(cycle.status).toBe(200);
    const added = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}/timetable-config`, {
      op: "add_slot",
      slot: {
        id: "g14",
        cycle_day: 13,
        weekday: 0,
        start: "08:00",
        end: "09:00",
        label: "Domingo da segunda semana",
        detail: "",
      },
    });
    expect(added.status).toBe(200);
    expect(added.json.config).toMatchObject({ timetable_cycle_days: 14, timetable_cycle_anchor: "2026-08-24" });
    expect(added.json.config.timetable[0]).toMatchObject({ cycle_day: 13, weekday: 0 });
  });
  it("uses the same mutation in Routine, preserves its config and does not let a member write", async () => {
    const owner = await h.createUser("Rotina com grade");
    const member = await h.createUser("Convidada");
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "cycle",
      title: "Semana",
      config: { mode: "weekly", keep: "estrutura" },
    });
    const sourceId = created.json.source.id as string;

    const changed = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}/timetable-config`, {
      op: "add_slot",
      slot: { id: "g2", weekday: 4, start: "19:00", end: "20:00", label: "Curso", detail: "Online" },
    });
    expect(changed.status).toBe(200);
    expect(changed.json.config).toMatchObject({ mode: "weekly", keep: "estrutura" });

    // A Routine client may save another configuration with an old copy of the timetable. The broad route preserves
    // the current D1 version; only timetable-config writes times.
    const cyclePatch = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}`, {
      config: { mode: "weekly", keep: "ajustada", timetable: [] },
    });
    expect(cyclePatch.status).toBe(200);
    const afterCyclePatch = await h.request(owner.token, "GET", "/api/sources?include_retired=1");
    const preserved = (afterCyclePatch.json.sources as any[]).find((entry) => entry.id === sourceId);
    expect(preserved.config).toMatchObject({ keep: "ajustada" });
    expect(preserved.config.timetable[0]).toMatchObject({ id: "g2", label: "Curso" });

    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`, {});
    expect((await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {})).status).toBe(201);
    const denied = await h.request(member.token, "PATCH", `/api/sources/${sourceId}/timetable-config`, {
      op: "delete_slot",
      id: "g2",
    });
    expect(denied.status).toBe(404);

    const deniedRename = await h.request(member.token, "PATCH", `/api/sources/${sourceId}`, { title: "Invadida" });
    expect(deniedRename.status).toBe(404);
    const renamed = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}`, {
      title: "Minha semana",
      color: "#123456",
    });
    expect(renamed.status).toBe(200);
    expect(renamed.json.source).toMatchObject({ title: "Minha semana", color: "#123456" });
    expect(renamed.json.source.config.timetable[0]).toMatchObject({ id: "g2", label: "Curso" });
    const encryptedTitle = await h.db
      .prepare("SELECT title, title_enc, enc FROM sources WHERE id=?1")
      .bind(sourceId)
      .first();
    expect(encryptedTitle).toMatchObject({ title: "", enc: 1 });
    expect(encryptedTitle?.title_enc).toBeTruthy();

    const copied = await h.request(member.token, "POST", `/api/sources/${sourceId}/copy`, {});
    expect(copied.status).toBe(201);
    expect(copied.json.source.config).toMatchObject({ keep: "ajustada" });
    expect(copied.json.source.config.timetable[0]).toMatchObject({ label: "Curso", detail: "Online" });
  });
});

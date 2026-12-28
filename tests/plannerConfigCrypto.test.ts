import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mutatePlannerConfig } from "../shared/plannerConfig";
import { backfillUser } from "../worker/lib/backfill";
import type { Env } from "../worker/env";
import { makeHarness, type Harness } from "./helpers/worker";

describe("mutatePlannerConfig", () => {
  it("also removes the subject's classes, without creating items or attendance", () => {
    const result = mutatePlannerConfig(
      {
        disciplines: [
          { key: "bio", label: "Biologia", color: "#123456" },
          { key: "art", label: "Artes", color: "#654321" },
        ],
        classes: [
          { id: "bio-1", discipline: "bio", weekday: 1, start: "08:00", end: "09:00", room: "12" },
          { id: "art-1", discipline: "art", weekday: 2, start: "10:00", end: "", room: "" },
        ],
      },
      { op: "delete_discipline", key: "bio" },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.disciplines).toEqual([{ key: "art", label: "Artes", color: "#654321" }]);
    expect(result.config.classes).toEqual([
      { id: "art-1", discipline: "art", weekday: 2, start: "10:00", end: "", room: "" },
    ]);
    expect(result.config).not.toHaveProperty("items");
  });

  it("creates the subject and first class as a single atomic intent", () => {
    const result = mutatePlannerConfig(
      { disciplines: [], classes: [] },
      {
        op: "add_discipline_class",
        discipline: { key: "fis", label: "Física", color: "#334455" },
        slot: { id: "fis-1", discipline: "fis", weekday: 3, start: "14:00", end: "15:30", room: "Lab" },
      },
    );
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.config.disciplines).toHaveLength(1);
    expect(result.config.classes).toHaveLength(1);
  });
});

describe("Studies config · encryption, concurrency and transport", () => {
  let h: Harness;
  const KEK = randomBytes(32).toString("base64");
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("encrypts personal text, reassembles it in the API/export and does not lose concurrent mutations", async () => {
    const owner = await h.createUser("Grade");
    const label = "ZZ-Grade-Biologia-7f2";
    const room = "ZZ-Sala-Laboratório-7f2";
    const unit = "ZZ-Universidade-7f2";
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "planner",
      title: "Estudos",
      config: {
        disciplines: [{ key: "bio", label, color: "#334455" }],
        classes: [{ id: "bio-base", discipline: "bio", weekday: 1, start: "08:00", end: "09:00", room }],
        study_unit: "custom",
        study_unit_custom: unit,
        study_period: "semester",
        study_period_custom: "",
      },
    });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;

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
    expect(stored?.planner_text_enc).toBeTruthy();
    expect(stored?.config_json).not.toContain(label);
    expect(stored?.config_json).not.toContain(room);
    expect(stored?.config_json).not.toContain(unit);

    const read = await h.request(owner.token, "GET", "/api/sources?include_retired=1");
    const source = (read.json.sources as any[]).find((entry) => entry.id === sourceId);
    expect(source.config.disciplines[0].label).toBe(label);
    expect(source.config.classes[0].room).toBe(room);
    expect(source.config.study_unit_custom).toBe(unit);

    const broadPatch = await h.request(owner.token, "PATCH", `/api/sources/${sourceId}`, {
      config: source.config,
    });
    expect(broadPatch.status).toBe(422);
    expect(broadPatch.json.error).toBe("narrow_mutation_required");

    const [one, two] = await Promise.all([
      h.request(owner.token, "PATCH", `/api/sources/${sourceId}/planner-config`, {
        op: "add_class",
        slot: { id: "bio-2", discipline: "bio", weekday: 2, start: "10:00", end: "11:00", room: "A" },
      }),
      h.request(owner.token, "PATCH", `/api/sources/${sourceId}/planner-config`, {
        op: "add_class",
        slot: { id: "bio-3", discipline: "bio", weekday: 3, start: "13:00", end: "14:00", room: "B" },
      }),
    ]);
    expect([one.status, two.status]).toEqual([200, 200]);

    const after = await h.request(owner.token, "GET", "/api/sources?include_retired=1");
    const afterSource = (after.json.sources as any[]).find((entry) => entry.id === sourceId);
    expect(afterSource.config.classes.map((entry: any) => entry.id).sort()).toEqual(["bio-2", "bio-3", "bio-base"]);

    const exported = await h.request(owner.token, "GET", "/api/auth/export");
    const exportedRow = (exported.json.sources as any[]).find((entry) => entry.id === sourceId);
    const exportedConfig = JSON.parse(exportedRow.config_json);
    expect(exportedConfig.disciplines[0].label).toBe(label);
    expect(exportedConfig.classes.find((entry: any) => entry.id === "bio-base").room).toBe(room);
    expect(exportedConfig.study_unit_custom).toBe(unit);
  });

  // SENTINEL (2026-08-26): the data protection (LGPD) export delivers the TIMETABLE readable, as it delivers
  // Studies.
  //
  // The export decoration step filtered by type (`tasks`/`planner`) and forgot `timetable` and the timetable inside
  // `cycle`, which both write the same encrypted sidecar. Result: the person asked for their own data and received
  // the timetable WITHOUT `label` and WITHOUT `detail`, with raw `planner_text_enc` in a column, because
  // decryptRowsForExport only knows how to decrypt plaintext-column/encrypted-column pairs.
  //
  // In a legal export, unreadable data is data not delivered. And the route's own comment already promised
  // "decorate the same as the API (GET /sources)" while the filter did the opposite: the test above covered only
  // `planner`, and the promise held only halfway for years without anyone seeing it.
  it("data protection export: the timetable comes out readable, not only Studies", async () => {
    const owner = await h.createUser("Dona da grade solta");
    const label = "ZZ-Grade-Fisioterapia-9c1";
    const detail = "ZZ-Clínica-Sala-4-9c1";

    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "timetable",
      title: "Grade",
      config: {
        timetable: [{ id: "fis-seg", weekday: 1, start: "08:00", end: "09:00", label, detail }],
      },
    });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;

    // precondition: the personal text really did go to the encrypted sidecar, it did not stay in config_json
    const stored = await h.db
      .prepare("SELECT config_json, planner_conv, planner_enc, planner_text_enc FROM sources WHERE id = ?1")
      .bind(sourceId)
      .first<{ config_json: string; planner_conv: number; planner_enc: number; planner_text_enc: string | null }>();
    expect(stored).toMatchObject({ planner_conv: 1, planner_enc: 1 });
    expect(stored?.planner_text_enc).toBeTruthy();
    expect(stored?.config_json, "o rótulo não pode ficar em claro no config").not.toContain(label);
    expect(stored?.config_json).not.toContain(detail);

    // control: the API already reads correctly, which isolates the failure to the EXPORT, not to decryption
    const read = await h.request(owner.token, "GET", "/api/sources?include_retired=1");
    const source = (read.json.sources as any[]).find((entry) => entry.id === sourceId);
    expect(source.config.timetable[0].label).toBe(label);
    expect(source.config.timetable[0].detail).toBe(detail);

    // the sentinel: the export has to deliver the same as the API
    const exported = await h.request(owner.token, "GET", "/api/auth/export");
    const exportedRow = (exported.json.sources as any[]).find((entry) => entry.id === sourceId);
    const exportedConfig = JSON.parse(exportedRow.config_json);
    expect(exportedConfig.timetable[0].label, "a grade não pode sair sem rótulo no export").toBe(label);
    expect(exportedConfig.timetable[0].detail).toBe(detail);
    // and no trace of encryption, as exportCrypto.test.ts requires of the other tables
    expect(exportedRow.planner_text_enc, "o sidecar cifrado não viaja junto do dado já remontado").toBeNull();
    expect(JSON.stringify(exportedRow)).not.toContain(stored!.planner_text_enc);
  });

  it("a member only reads; copy and transfer re-encrypt for the new row or new owner", async () => {
    const owner = await h.createUser("Dona da grade");
    const member = await h.createUser("Pessoa convidada");
    const label = "Cálculo reservado";
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "planner",
      title: "Faculdade",
      config: { disciplines: [{ key: "cal", label, color: "#445566" }], classes: [] },
    });
    const sourceId = created.json.source.id as string;
    const before = await h.db
      .prepare("SELECT planner_text_enc FROM sources WHERE id = ?1")
      .bind(sourceId)
      .first<{ planner_text_enc: string }>();

    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`, {});
    expect((await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {})).status).toBe(201);
    const denied = await h.request(member.token, "PATCH", `/api/sources/${sourceId}/planner-config`, {
      op: "add_discipline",
      discipline: { key: "x", label: "Não pode", color: "#111111" },
    });
    expect(denied.status).toBe(404);

    const copied = await h.request(member.token, "POST", `/api/sources/${sourceId}/copy`, {});
    expect(copied.status).toBe(201);
    expect(copied.json.source.config.disciplines[0].label).toBe(label);
    const copiedRow = await h.db
      .prepare("SELECT config_json, planner_enc, planner_text_enc FROM sources WHERE id = ?1")
      .bind(copied.json.source.id)
      .first<{ config_json: string; planner_enc: number; planner_text_enc: string }>();
    expect(copiedRow?.planner_enc).toBe(1);
    expect(copiedRow?.config_json).not.toContain(label);
    expect(copiedRow?.planner_text_enc).not.toBe(before?.planner_text_enc);

    expect(
      (
        await h.request(owner.token, "POST", `/api/sources/${sourceId}/transfer`, {
          to_user_id: member.id,
        })
      ).status,
    ).toBe(201);
    expect((await h.request(member.token, "POST", `/api/sources/${sourceId}/transfer/accept`, {})).status).toBe(200);
    const transferred = await h.request(member.token, "GET", "/api/sources?include_retired=1");
    const received = (transferred.json.sources as any[]).find((entry) => entry.id === sourceId);
    expect(received.config.disciplines[0].label).toBe(label);
    const transferredRow = await h.db
      .prepare("SELECT user_id, config_json, planner_enc, planner_text_enc FROM sources WHERE id = ?1")
      .bind(sourceId)
      .first<{ user_id: string; config_json: string; planner_enc: number; planner_text_enc: string }>();
    expect(transferredRow?.user_id).toBe(member.id);
    expect(transferredRow?.planner_enc).toBe(1);
    expect(transferredRow?.config_json).not.toContain(label);
    expect(transferredRow?.planner_text_enc).not.toBe(before?.planner_text_enc);
  });

  it("backfill separates and encrypts text of a legacy timetable", async () => {
    const owner = await h.createUser("Grade antiga");
    const sourceId = crypto.randomUUID();
    const marker = "ZZ-Grade-Legada-4d8";
    await h.db
      .prepare(
        "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1,?2,'planner','Estudos',?3,0)",
      )
      .bind(
        sourceId,
        owner.id,
        JSON.stringify({
          disciplines: [{ key: "hist", label: marker, color: "#776655" }],
          classes: [{ id: "hist-1", discipline: "hist", weekday: 4, start: "09:00", end: "", room: marker }],
        }),
      )
      .run();

    const result = await backfillUser(h.db, { CONTENT_KEK: KEK } as Env, owner.id);
    if ("disabled" in result) throw new Error("backfill não deveria estar desabilitado");
    expect(result.by_table.converted.planner_config).toBe(1);
    expect(result.by_table.remaining.planner_config).toBe(0);
    const row = await h.db
      .prepare("SELECT config_json, planner_conv, planner_enc, planner_text_enc FROM sources WHERE id = ?1")
      .bind(sourceId)
      .first<{ config_json: string; planner_conv: number; planner_enc: number; planner_text_enc: string }>();
    expect(row).toMatchObject({ planner_conv: 1, planner_enc: 1 });
    expect(row?.config_json).not.toContain(marker);
    expect(row?.planner_text_enc).toBeTruthy();

    const read = await h.request(owner.token, "GET", "/api/sources?include_retired=1");
    const restored = (read.json.sources as any[]).find((entry) => entry.id === sourceId);
    expect(restored.config.disciplines[0].label).toBe(marker);
    expect(restored.config.classes[0].room).toBe(marker);
  });
});

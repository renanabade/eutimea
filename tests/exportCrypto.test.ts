// tests/exportCrypto.test.ts — GET /auth/export decifra Classe C antes de sair do banco
// (docs/ENCRYPTION.md, worker/lib/exportCrypto.ts). A promessa "seus dados saem em JSON
// legível" (landing + /privacy) não pode quebrar quando a cifra liga.
//   • note_pages e agenda_events cifrados (regime 'server') exportam título/corpo LEGÍVEIS.
//   • agenda_exceptions: o título de "só este dia" volta MESCLADO no payload_json, como sempre
//     esteve pro usuário (o Worker some com o title_enc; a pessoa não vê rastro de cifra).
//   • linha regime 'e2e' (note_pages): ciphertext sai como está + `e2e_encrypted: true` explícito.
//   • sem CONTENT_KEK: export continua idêntico a antes (nada cifrado, nada a decifrar).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");

describe("GET /auth/export · decifra Classe C (CONTENT_KEK presente)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("note_pages cifrada exporta título/corpo legíveis", async () => {
    const user = await h.createUser("Ana");
    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Diário",
      body: "hoje foi um dia açúcar 🍰",
    });
    const id = created.json.page.id as string;
    const row = await h.db.prepare("SELECT enc FROM note_pages WHERE id = ?1").bind(id).first<{ enc: number }>();
    expect(row!.enc, "confirma que realmente cifrou, senão o teste não prova nada").toBe(1);

    const exported = await h.request(user.token, "GET", "/api/auth/export");
    expect(exported.status).toBe(200);
    const note = (exported.json.notes as any[]).find((n) => n.id === id);
    expect(note.title).toBe("Diário");
    expect(note.body).toBe("hoje foi um dia açúcar 🍰");
    expect(note.title_enc).toBeNull();
    expect(note.body_enc).toBeNull();
  });

  it("agenda_events cifrado exporta título legível", async () => {
    const user = await h.createUser("Beto");
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    const sourceId = src.json.source.id as string;
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Dentista",
      date: "2026-08-10",
    });
    const id = created.json.event.id as string;
    const row = await h.db.prepare("SELECT enc FROM agenda_events WHERE id = ?1").bind(id).first<{ enc: number }>();
    expect(row!.enc).toBe(1);

    const exported = await h.request(user.token, "GET", "/api/auth/export");
    const event = (exported.json.events as any[]).find((e) => e.id === id);
    expect(event.title).toBe("Dentista");
    expect(event.title_enc).toBeNull();
  });

  it("agenda_exceptions cifrada exporta título MESCLADO de volta no payload_json", async () => {
    const user = await h.createUser("Carla");
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    const sourceId = src.json.source.id as string;
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Ensaio",
      date: "2026-09-01",
      recurrence: { freq: "weekly" },
    });
    const seriesId = created.json.event.series_id as string;
    await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-09-08",
      action: "modify",
      payload: { title: "Ensaio adiado", all_day: false, start_time: "19:00" },
    });

    const exported = await h.request(user.token, "GET", "/api/auth/export");
    const exception = (exported.json.exceptions as any[]).find((e: any) => e.series_id === seriesId);
    expect(exception.enc).toBe(1);
    const payload = JSON.parse(exception.payload_json);
    expect(payload.title).toBe("Ensaio adiado");
    expect(payload.start_time).toBe("19:00");
    expect(exception.title_enc).toBeNull();
  });

  it("linha e2e (note_pages) exporta o ciphertext como está, com marca explícita e2e_encrypted", async () => {
    const user = await h.createUser("Dora");
    const created = await h.request(user.token, "POST", "/api/writing", { kind: "page", title: "T", body: "B" });
    const id = created.json.page.id as string;
    // simula uma página migrada pelo caminho E2E antigo (0019/0021): title_enc/body_enc são
    // ciphertext opaco que o Worker NUNCA teve a chave de abrir.
    await h.db
      .prepare(
        "UPDATE note_pages SET title = '', body = '', title_enc = 'eutc1.aaaa.bbbb', body_enc = 'eutc1.cccc.dddd', enc = 1, enc_mode = 'e2e' WHERE id = ?1",
      )
      .bind(id)
      .run();

    const exported = await h.request(user.token, "GET", "/api/auth/export");
    const note = (exported.json.notes as any[]).find((n: any) => n.id === id);
    expect(note.e2e_encrypted).toBe(true);
    expect(note.title_enc).toBe("eutc1.aaaa.bbbb");
    expect(note.body_enc).toBe("eutc1.cccc.dddd");
  });
});

describe("GET /auth/export · sem CONTENT_KEK (comportamento de sempre)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("nada cifrado, export idêntico a antes", async () => {
    const user = await h.createUser("SemKek");
    await h.request(user.token, "POST", "/api/writing", { kind: "page", title: "Claro", body: "sem cifra" });
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: src.json.source.id,
      title: "Evento claro",
      date: "2026-01-01",
    });

    const exported = await h.request(user.token, "GET", "/api/auth/export");
    expect(exported.status).toBe(200);
    expect((exported.json.notes as any[]).some((n: any) => n.title === "Claro")).toBe(true);
    expect((exported.json.events as any[]).some((e: any) => e.title === "Evento claro")).toBe(true);
  });
});

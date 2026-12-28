// tests/agendaCrypto.test.ts — CONTRATO do regime 'server' ponta a ponta (docs/ENCRYPTION.md,
// migration 0022) nas rotas de worker/routes/agenda.ts. HTTP de verdade contra o Worker sobre um
// D1 efêmero (mesmo harness dos outros testes de rota — ver tests/writingCrypto.test.ts, que
// cobre o mesmo contrato pra note_pages). Cobre:
//   • round-trip com unicode/emoji: banco guarda ciphertext, API devolve o título original.
//   • série recorrente com UMA exceção que muda o título de um dia só: aquele dia vem com o
//     título sobrescrito e decifrado; os outros dias vêm com o título da série.
//   • agenda COMPARTILHADA: membro lê decifrado com a DEK do DONO; estranho continua not_found.
//   • sem CONTENT_KEK: tudo em claro, nada quebra.
//   • backfill: eventos e exceções antigos viram cifrados; idempotente; estado misto correto.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");

async function makeCalendar(h: Harness, token: string): Promise<string> {
  const src = await h.request(token, "POST", "/api/sources", { type: "calendar", title: "Agenda", category_ids: [] });
  return src.json.source.id as string;
}

describe("cifra 'server' · agenda ponta a ponta (CONTENT_KEK presente)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  async function rawEvent(id: string) {
    return h.db
      .prepare("SELECT title, title_enc, location, location_enc, enc, user_id FROM agenda_events WHERE id = ?1")
      .bind(id)
      .first<{
        title: string;
        title_enc: string | null;
        location: string | null;
        location_enc: string | null;
        enc: number;
        user_id: string;
      }>();
  }
  async function occurrences(token: string, sourceId: string, from: string, to: string) {
    const r = await h.request(token, "GET", `/api/agenda?source_id=${sourceId}&from=${from}&to=${to}`);
    return r.json.occurrences as any[];
  }

  it("POST cifra na hora: banco guarda ciphertext, API devolve o claro — unicode/emoji", async () => {
    const user = await h.createUser("Ana");
    const sourceId = await makeCalendar(h, user.token);

    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Dentista — café com açúcar 🍰",
      location: "Clínica São João, sala 4",
      date: "2026-08-10",
    });
    expect(created.status).toBe(201);
    const id = created.json.event.id as string;
    expect(created.json.event.title).toBe("Dentista — café com açúcar 🍰");
    expect(created.json.event.location).toBe("Clínica São João, sala 4");

    const row = await rawEvent(id);
    expect(row!.title, "o claro NUNCA fica gravado").toBe("");
    expect(row!.enc).toBe(1);
    expect(row!.title_enc!.startsWith("eutc2.")).toBe(true);
    expect(row!.location, "o local claro também nunca fica gravado").toBe("");
    expect(row!.location_enc!.startsWith("eutc2.")).toBe(true);

    const occ = await occurrences(user.token, sourceId, "2026-08-01", "2026-08-31");
    expect(occ.find((o) => o.event_id === id)?.title).toBe("Dentista — café com açúcar 🍰");
    expect(occ.find((o) => o.event_id === id)?.location).toBe("Clínica São João, sala 4");
  });

  it("PATCH cifra o título novo e decifra de volta", async () => {
    const user = await h.createUser("Beto");
    const sourceId = await makeCalendar(h, user.token);
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Reunião",
      date: "2026-08-05",
    });
    const id = created.json.event.id as string;

    const patched = await h.request(user.token, "PATCH", `/api/agenda/events/${id}`, { title: "Reunião com o time" });
    expect(patched.status).toBe(200);
    expect(patched.json.event.title).toBe("Reunião com o time");

    const row = await rawEvent(id);
    expect(row!.title).toBe("");
    expect(row!.enc).toBe(1);
  });

  it("série recorrente + exceção que muda o título de UM dia — só aquele dia vem sobrescrito", async () => {
    const user = await h.createUser("Carla");
    const sourceId = await makeCalendar(h, user.token);

    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Ensaio do coral",
      date: "2026-09-01",
      recurrence: { freq: "weekly" },
    });
    expect(created.status).toBe(201);
    const seriesId = created.json.event.series_id as string;

    // exceção "só este dia" (2026-09-08): muda o título, mantém o resto
    const ex = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-09-08",
      action: "modify",
      payload: { title: "Ensaio ADIADO — só hoje", all_day: false, start_time: "19:00", end_time: "21:00", tone: null },
    });
    expect(ex.status).toBe(200);

    // a exceção gravou title_enc cifrado, não title em claro no payload_json
    const exRow = await h.db
      .prepare("SELECT payload_json, title_enc, enc FROM agenda_exceptions WHERE series_id = ?1 AND original_date = ?2")
      .bind(seriesId, "2026-09-08")
      .first<{ payload_json: string; title_enc: string | null; enc: number }>();
    expect(exRow!.enc).toBe(1);
    expect(exRow!.title_enc!.startsWith("eutc2.")).toBe(true);
    expect(JSON.parse(exRow!.payload_json).title, "título NÃO fica no payload_json em claro").toBeUndefined();

    const occ = await occurrences(user.token, sourceId, "2026-09-01", "2026-09-29");
    const day1 = occ.find((o) => o.date === "2026-09-01");
    const day8 = occ.find((o) => o.date === "2026-09-08");
    const day15 = occ.find((o) => o.date === "2026-09-15");
    expect(day1?.title).toBe("Ensaio do coral");
    expect(day8?.title, "só este dia vem com o título sobrescrito e decifrado").toBe("Ensaio ADIADO — só hoje");
    expect(day8?.modified).toBe(true);
    expect(day15?.title).toBe("Ensaio do coral");
    expect(day15?.modified).toBe(false);
  });

  it("§9 agenda compartilhada: membro lê decifrado com a DEK do dono; cria evento que o dono lê; estranho é not_found", async () => {
    const dono = await h.createUser("Dono");
    const membro = await h.createUser("Membro");
    const estranho = await h.createUser("Estranho");
    const sourceId = await makeCalendar(h, dono.token);

    const created = await h.request(dono.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Segredo do dono",
      date: "2026-10-01",
    });
    expect(created.status).toBe(201);

    // confirma que cifrou de verdade (senão o teste não prova nada)
    const row = await rawEvent(created.json.event.id);
    expect(row!.enc).toBe(1);
    expect(row!.user_id).toBe(dono.id);

    const invite = await h.request(dono.token, "POST", `/api/sources/${sourceId}/invite`);
    expect(invite.status).toBe(201);
    const token = invite.json.token as string;
    const accept = await h.request(membro.token, "POST", `/api/invites/${token}/accept`);
    expect(accept.status).toBe(201);

    const vistoPeloMembro = await occurrences(membro.token, sourceId, "2026-10-01", "2026-10-31");
    expect(vistoPeloMembro.find((o) => o.title === "Segredo do dono")).toBeTruthy();

    // o membro CRIA um evento (grava com a DEK do dono) — o dono precisa conseguir ler decifrado
    const criadoPeloMembro = await h.request(membro.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Marcado pelo convidado",
      date: "2026-10-05",
    });
    expect(criadoPeloMembro.status).toBe(201);
    expect(criadoPeloMembro.json.event.title).toBe("Marcado pelo convidado");
    const vistoPeloDono = await occurrences(dono.token, sourceId, "2026-10-01", "2026-10-31");
    expect(vistoPeloDono.find((o) => o.title === "Marcado pelo convidado")).toBeTruthy();

    // estranho não enxerga a fonte nem os eventos
    const semAcesso = await h.request(
      estranho.token,
      "GET",
      `/api/agenda?source_id=${sourceId}&from=2026-10-01&to=2026-10-31`,
    );
    expect(semAcesso.status).toBe(404);
  });

  it("backfill: eventos e exceções antigos viram cifrados; idempotente; estado misto correto", async () => {
    const user = await h.createUser("Elis");
    const sourceId = await makeCalendar(h, user.token);

    const ids: string[] = [];
    for (const title of ["Feira", "Dentista", "Aniversário"]) {
      const r = await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: sourceId,
        title,
        date: "2026-11-01",
      });
      ids.push(r.json.event.id as string);
    }
    // simula linhas "de antes da migration": título em claro, enc=0
    for (const [i, title] of ["Feira", "Dentista", "Aniversário"].entries()) {
      await h.db
        .prepare("UPDATE agenda_events SET title = ?1, title_enc = NULL, enc = 0 WHERE id = ?2")
        .bind(title, ids[i])
        .run();
    }
    // uma exceção "antiga": título dentro do payload_json em claro, enc=0
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Série antiga",
      date: "2026-11-02",
      recurrence: { freq: "weekly" },
    });
    const seriesId = created.json.event.series_id as string;
    await h.db
      .prepare("UPDATE agenda_events SET title = 'Série antiga', title_enc = NULL, enc = 0 WHERE id = ?1")
      .bind(seriesId)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_exceptions (id, user_id, series_id, original_date, action, payload_json, enc) VALUES (?1,?2,?3,?4,'modify',?5,0)",
      )
      .bind("ex-antiga", user.id, seriesId, "2026-11-09", JSON.stringify({ title: "Só esta semana", all_day: false }))
      .run();

    const first = await h.request(user.token, "POST", "/api/agenda/enc/backfill");
    expect(first.status).toBe(200);
    expect(first.json.converted).toBe(5); // 3 eventos soltos + 1 série + 1 exceção
    expect(first.json.remaining).toBe(0);

    for (const id of [...ids, seriesId]) {
      const row = await rawEvent(id);
      expect(row!.enc).toBe(1);
      expect(row!.title).toBe("");
    }
    const exRow = await h.db
      .prepare("SELECT title_enc, enc, payload_json FROM agenda_exceptions WHERE id = 'ex-antiga'")
      .first<any>();
    expect(exRow.enc).toBe(1);
    expect(exRow.title_enc.startsWith("eutc2.")).toBe(true);
    expect(JSON.parse(exRow.payload_json).title).toBeUndefined();

    const occ = await occurrences(user.token, sourceId, "2026-11-01", "2026-11-30");
    expect(occ.find((o) => o.event_id === ids[0])?.title).toBe("Feira");
    expect(occ.find((o) => o.date === "2026-11-09" && o.series_id === seriesId)?.title).toBe("Só esta semana");

    // idempotente
    const second = await h.request(user.token, "POST", "/api/agenda/enc/backfill");
    expect(second.status).toBe(200);
    expect(second.json.converted).toBe(0);
    expect(second.json.remaining).toBe(0);
  });
});

describe("cifra 'server' · agenda SEM CONTENT_KEK (dev local sem segredo)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("tudo em claro: evento, exceção e backfill não quebram", async () => {
    const user = await h.createUser("SemKek");
    const sourceId = await makeCalendar(h, user.token);

    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Sem cifra nenhuma",
      date: "2026-12-01",
      recurrence: { freq: "weekly" },
    });
    expect(created.status).toBe(201);
    const seriesId = created.json.event.series_id as string;

    const row = await h.db
      .prepare("SELECT title, enc, title_enc FROM agenda_events WHERE id = ?1")
      .bind(created.json.event.id)
      .first<any>();
    expect(row.title).toBe("Sem cifra nenhuma");
    expect(row.enc).toBe(0);
    expect(row.title_enc).toBeNull();

    const ex = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-12-08",
      action: "modify",
      payload: { title: "Título só este dia", all_day: false },
    });
    expect(ex.status).toBe(200);
    const exRow = await h.db
      .prepare("SELECT payload_json, enc, title_enc FROM agenda_exceptions WHERE series_id = ?1")
      .bind(seriesId)
      .first<any>();
    expect(JSON.parse(exRow.payload_json).title).toBe("Título só este dia");
    expect(exRow.enc).toBe(0);
    expect(exRow.title_enc).toBeNull();

    const backfill = await h.request(user.token, "POST", "/api/agenda/enc/backfill");
    expect(backfill.status).toBe(422);
    expect(backfill.json.error).toBe("encryption_disabled");
  });
});

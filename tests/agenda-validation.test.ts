// tests/agenda-validation.test.ts — Agenda: validação REAL de data/hora + override all_day.
// Antes, o schema aceitava "2026-13-45"/"25:99" e fim antes do início (viravam eventos
// impossíveis), e o override de all_day de "só este dia" era descartado na expansão.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createEventSchema, updateEventSchema } from "@shared/schemas";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

describe("agenda — schema valida data/hora de verdade (auditoria de Agenda)", () => {
  const base = { source_id: "s1", title: "Reunião", date: "2026-06-15" };

  it("recusa mês/dia impossíveis", () => {
    expect(createEventSchema.safeParse({ ...base, date: "2026-13-45" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, date: "2026-02-30" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, date: "2026-00-10" }).success).toBe(false);
  });

  it("aceita datas reais (inclusive bissexto)", () => {
    expect(createEventSchema.safeParse({ ...base, date: "2026-06-15" }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, date: "2028-02-29" }).success).toBe(true); // 2028 bissexto
    expect(createEventSchema.safeParse({ ...base, date: "2026-02-29" }).success).toBe(false); // 2026 não é
  });

  it("recusa horas impossíveis", () => {
    expect(createEventSchema.safeParse({ ...base, start_time: "25:99" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, start_time: "24:00" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, start_time: "08:60" }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, start_time: "09:30", end_time: "10:00" }).success).toBe(true);
  });

  // Mudou em 2026-08-14: fim MENOR que o início deixou de ser erro e virou evento que atravessa
  // a meia-noite (plantão, virada de ano, show que acaba 00:30). A RFC 5545 §3.6.1 só exige fim
  // posterior ao início NO INSTANTE, nunca na mesma data, e sem coluna de data-fim o próprio
  // `end_time < start_time` já carrega o "+1 dia" (shared/eventTime.ts). Duração zero segue fora.
  it("aceita fim antes do início (atravessa a meia-noite), mas recusa duração zero", () => {
    expect(createEventSchema.safeParse({ ...base, start_time: "23:00", end_time: "00:30" }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, start_time: "21:00", end_time: "06:00" }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, start_time: "10:00", end_time: "10:00" }).success).toBe(false);
    expect(
      createEventSchema.safeParse({ ...base, all_day: true, start_time: "10:00", end_time: "10:00" }).success,
    ).toBe(true);
  });

  it("recusa until < início da série", () => {
    const rec = { freq: "daily" as const };
    expect(createEventSchema.safeParse({ ...base, recurrence: { ...rec, until: "2026-06-01" } }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...base, recurrence: { ...rec, until: "2026-06-30" } }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...base, recurrence: { ...rec, until: "2026-13-01" } }).success).toBe(false); // data irreal
  });

  it("updateEventSchema aplica as mesmas regras de hora", () => {
    expect(updateEventSchema.safeParse({ start_time: "23:00", end_time: "00:30" }).success).toBe(true);
    expect(updateEventSchema.safeParse({ start_time: "10:00", end_time: "10:00" }).success).toBe(false);
    expect(updateEventSchema.safeParse({ date: "2026-13-01" }).success).toBe(false);
    expect(updateEventSchema.safeParse({ start_time: "09:00", end_time: "10:00" }).success).toBe(true);
  });
});

describe("agenda — override de all_day na expansão (fim-a-fim)", () => {
  let h: Harness;
  let user: TestUser;
  let sourceId: string;

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser();
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    sourceId = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("modify de 'só este dia' pode desligar all_day e ganhar horário", async () => {
    // série diária, TODA dia-inteiro
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Feriado",
      date: "2026-06-01",
      all_day: true,
      recurrence: { freq: "daily" },
    });
    expect(created.status).toBe(201);
    const seriesId = created.json.event.series_id;

    // exceção "só este dia" (2026-06-03): deixa de ser dia-inteiro e ganha horário
    const ex = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-06-03",
      action: "modify",
      payload: { all_day: false, start_time: "14:00", end_time: "15:00" },
    });
    expect(ex.status).toBe(200);

    const got = await h.request(user.token, "GET", `/api/agenda?source_id=${sourceId}&from=2026-06-01&to=2026-06-05`);
    const byDate = Object.fromEntries(got.json.occurrences.map((o: any) => [o.date, o]));
    expect(byDate["2026-06-01"].all_day).toBe(true); // dia normal da série: segue all-day
    expect(byDate["2026-06-03"].all_day).toBe(false); // override aplicado (antes vinha true)
    expect(byDate["2026-06-03"].start_time).toBe("14:00");
  });

  it("'Este dia' com data nova move só aquela ocorrência e recusa data inválida", async () => {
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Aula",
      date: "2026-07-06",
      start_time: "09:00",
      end_time: "10:00",
      recurrence: { freq: "weekly", byDays: [1] },
    });
    const seriesId = created.json.event.series_id;
    const bad = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-07-13",
      action: "modify",
      payload: { date: "13/07/2026" },
    });
    expect(bad.status).toBe(400);
    const moved = await h.request(user.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-07-13",
      action: "modify",
      payload: { date: "2026-07-15", start_time: "18:00", end_time: "19:00" },
    });
    expect(moved.status).toBe(200);
    const got = await h.request(user.token, "GET", `/api/agenda?source_id=${sourceId}&from=2026-07-01&to=2026-07-31`);
    const aula = got.json.occurrences.filter((o: any) => o.series_id === seriesId);
    expect(aula.map((o: any) => o.date)).toEqual(["2026-07-06", "2026-07-15", "2026-07-20", "2026-07-27"]);
    const wednesday = aula.find((o: any) => o.date === "2026-07-15");
    expect(wednesday).toMatchObject({ original_date: "2026-07-13", start_time: "18:00", modified: true });
    expect(aula.find((o: any) => o.date === "2026-07-20").start_time).toBe("09:00");
    // A conclusão continua presa à ocorrência que a regra gerou.
    expect(wednesday.source_key).toContain("2026-07-13");
  });
});

describe("agenda — GET valida e limita a faixa [from, to] (anti-DoS do expandSeries)", () => {
  let h: Harness;
  let user: TestUser;
  let sourceId: string;
  const get = (qs: string) => h.request(user.token, "GET", `/api/agenda?source_id=${sourceId}&${qs}`);

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser();
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    sourceId = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("aceita as faixas que o front realmente pede (1 dia do Hoje; mês; ano folgado)", async () => {
    expect((await get("from=2026-07-18&to=2026-07-18")).status).toBe(200); // TodayCard: 1 dia
    expect((await get("from=2026-06-29&to=2026-08-09")).status).toBe(200); // mês (grade de 42 dias)
    expect((await get("from=2026-01-01&to=2026-12-31")).status).toBe(200); // 364 dias — visão anual
  });

  it("recusa faixa forjada com 422 (não roda o expandSeries até o HARD_CAP)", async () => {
    expect((await get("from=2026-01-01&to=9999-12-31")).status).toBe(422); // o ataque do relatório
    expect((await get("from=2026-01-01&to=2028-01-01")).status).toBe(422); // ~731 dias > 370
  });

  it("recusa faixa invertida (from > to) com 422", async () => {
    expect((await get("from=2026-08-01&to=2026-07-01")).status).toBe(422);
  });

  it("recusa datas que não são ISO YYYY-MM-DD real com 422", async () => {
    expect((await get("from=2026-6-1&to=2026-06-30")).status).toBe(422); // sem zero à esquerda
    expect((await get("from=2026-13-01&to=2026-13-05")).status).toBe(422); // mês irreal
    expect((await get("from=2026-02-30&to=2026-03-01")).status).toBe(422); // dia irreal
    expect((await get("from=ontem&to=hoje")).status).toBe(422); // lixo
  });

  it("faixas ausentes continuam 400 missing_params (comportamento anterior intacto)", async () => {
    expect((await get("from=2026-01-01")).status).toBe(400);
  });
});

describe("agenda — aniversários têm identidade própria e repetição anual canônica", () => {
  let h: Harness;
  let user: TestUser;
  let sourceId: string;

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser("Aniversários");
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    sourceId = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("guarda o nome e ano opcional, força dia inteiro e aparece nos anos seguintes", async () => {
    const created = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Lia",
      event_kind: "birthday",
      birth_year: 1992,
      date: "2026-08-12",
      all_day: false,
      start_time: "09:00",
      end_time: "10:00",
      tone: "urgente",
      recurrence: { freq: "daily" },
    });
    expect(created.status).toBe(201);
    expect(created.json.event).toMatchObject({
      title: "Lia",
      event_kind: "birthday",
      birth_year: 1992,
      all_day: true,
      start_time: null,
      end_time: null,
      tone: null,
      recurrence: { freq: "yearly" },
    });

    const nextYear = await h.request(
      user.token,
      "GET",
      `/api/agenda?source_id=${sourceId}&from=2027-08-01&to=2027-08-31`,
    );
    expect(nextYear.status).toBe(200);
    expect(nextYear.json.occurrences).toEqual([
      expect.objectContaining({ date: "2027-08-12", title: "Lia", event_kind: "birthday", birth_year: 1992 }),
    ]);
  });

  it("editar um aniversário não permite que ele perca a forma anual", async () => {
    const row = await h.db
      .prepare("SELECT id FROM agenda_events WHERE source_id = ?1 AND event_kind = 'birthday' LIMIT 1")
      .bind(sourceId)
      .first<{ id: string }>();
    const updated = await h.request(user.token, "PATCH", `/api/agenda/events/${row!.id}`, {
      title: "Lia S.",
      birth_year: null,
      all_day: false,
      recurrence: { freq: "monthly" },
    });
    expect(updated.status).toBe(200);
    expect(updated.json.event).toMatchObject({
      title: "Lia S.",
      birth_year: null,
      all_day: true,
      recurrence: { freq: "yearly" },
    });
  });
});

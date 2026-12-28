import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseIcs, serializeIcs } from "@shared/ics";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

const recurringIcs = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "X-WR-CALNAME:Agenda antiga",
  "BEGIN:VEVENT",
  "UID:rotina@example.com",
  "SUMMARY:Consulta semanal",
  "LOCATION:Clínica Central",
  "DTSTART:20260803T090000",
  "DTEND:20260803T100000",
  "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=8",
  "EXDATE:20260805T090000",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("ICS — parser e serializador", () => {
  it("preserva recorrência semanal e exclusões sem materializar ocorrências", () => {
    const parsed = parseIcs(recurringIcs, "America/Sao_Paulo");
    expect(parsed.name).toBe("Agenda antiga");
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0]).toMatchObject({
      uid: "rotina@example.com",
      title: "Consulta semanal",
      location: "Clínica Central",
      date: "2026-08-03",
      start_time: "09:00",
      recurrence: { freq: "weekly", byDays: [1, 3], count: 8 },
      exclusions: ["2026-08-05"],
      issues: [],
    });
  });

  it("exporta um calendário válido e volta a ler os dados essenciais", () => {
    const text = serializeIcs(
      [
        {
          uid: "evento-1@example.com",
          title: "Café, conversa; calma",
          location: "Sala 3, bloco A",
          date: "2026-08-04",
          start_time: "14:30",
          end_time: "15:15",
          all_day: false,
          recurrence: null,
        },
      ],
      "Minha agenda",
      new Date("2026-08-01T12:00:00Z"),
    );
    expect(text).toContain("BEGIN:VCALENDAR\r\n");
    expect(text).toContain("SUMMARY:Café\\, conversa\\; calma");
    expect(text).toContain("LOCATION:Sala 3\\, bloco A");
    expect(parseIcs(text).events[0]).toMatchObject({
      title: "Café, conversa; calma",
      location: "Sala 3, bloco A",
      start_time: "14:30",
    });
  });

  it("marca como não suportado o que perderia informação", () => {
    const text = recurringIcs.replace(
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=8",
      "RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,FR",
    );
    expect(parseIcs(text).events[0].issues).toContain("unsupported_recurrence");
  });

  // ---------------------------------------------------------------------------
  // O fuso no export. Antes daqui o eutimea exportava TODO evento como hora flutuante: o tipo
  // `IcsExportEvent` nem carregava o fuso. Quem abrisse o arquivo do outro lado do mundo via o
  // compromisso em outra hora, sem nenhum aviso.
  // ---------------------------------------------------------------------------
  const zonedEvent = {
    uid: "zonado@example.com",
    title: "Reunião",
    location: null,
    date: "2026-08-20",
    start_time: "14:00",
    end_time: "15:00",
    all_day: false,
    recurrence: null,
    time_zone: "America/Sao_Paulo",
  };

  it("evento com fuso sai com TZID e carrega o VTIMEZONE que a RFC §3.2.19 exige", () => {
    const text = serializeIcs([zonedEvent], "Minha agenda", new Date("2026-08-01T12:00:00Z"));
    expect(text).toContain("DTSTART;TZID=America/Sao_Paulo:20260820T140000");
    expect(text).toContain("DTEND;TZID=America/Sao_Paulo:20260820T150000");
    // TZID sem VTIMEZONE seria PIOR que hora flutuante: cliente estrito cai em UTC calado
    expect(text).toContain("BEGIN:VTIMEZONE");
    expect(text).toContain("TZID:America/Sao_Paulo");
    expect(text).toContain("END:VTIMEZONE");
    // o bloco vem antes do evento que o referencia
    expect(text.indexOf("BEGIN:VTIMEZONE")).toBeLessThan(text.indexOf("BEGIN:VEVENT"));
  });

  it("evento legado SEM fuso continua flutuante — o §7 proíbe inventar um agora", () => {
    const text = serializeIcs([{ ...zonedEvent, time_zone: null }], "Minha agenda", new Date("2026-08-01T12:00:00Z"));
    expect(text).toContain("DTSTART:20260820T140000");
    expect(text).not.toContain("TZID");
    expect(text).not.toContain("BEGIN:VTIMEZONE");
  });

  it("dia inteiro nunca leva fuso, mesmo se a linha tiver um salvo", () => {
    const text = serializeIcs(
      [{ ...zonedEvent, all_day: true, start_time: null, end_time: null }],
      "Minha agenda",
      new Date("2026-08-01T12:00:00Z"),
    );
    expect(text).toContain("DTSTART;VALUE=DATE:20260820");
    expect(text).not.toContain("TZID=");
    expect(text).not.toContain("BEGIN:VTIMEZONE");
  });

  it("EXDATE e RECURRENCE-ID levam o MESMO TZID do DTSTART", () => {
    // se as formas divergem, o cliente não casa a exclusão com a ocorrência expandida e sobra
    // uma ocorrência fantasma que ninguém consegue apagar
    const text = serializeIcs(
      [
        {
          ...zonedEvent,
          recurrence: { freq: "weekly", byDays: [4] },
          exclusions: ["2026-08-27"],
          modifications: [
            {
              original_date: "2026-09-03",
              title: "Reunião adiada",
              start_time: "16:00",
              end_time: "17:00",
              all_day: false,
              location: null,
            },
          ],
        },
      ],
      "Minha agenda",
      new Date("2026-08-01T12:00:00Z"),
    );
    expect(text).toContain("EXDATE;TZID=America/Sao_Paulo:20260827T140000");
    expect(text).toContain("RECURRENCE-ID;TZID=America/Sao_Paulo:20260903T140000");
  });

  it("ocorrência movida sai com RECURRENCE-ID do dia original e DTSTART do novo, e volta igual", () => {
    const text = serializeIcs(
      [
        {
          ...zonedEvent,
          recurrence: { freq: "weekly", byDays: [4] },
          exclusions: [],
          modifications: [
            {
              original_date: "2026-09-03",
              date: "2026-09-05",
              title: "Reunião no sábado",
              start_time: "10:00",
              end_time: "11:00",
              all_day: false,
              location: null,
            },
          ],
        },
      ],
      "Minha agenda",
      new Date("2026-08-01T12:00:00Z"),
    );
    expect(text).toContain("RECURRENCE-ID;TZID=America/Sao_Paulo:20260903T140000");
    expect(text).toContain("DTSTART;TZID=America/Sao_Paulo:20260905T100000");
    const [event] = parseIcs(text, "America/Sao_Paulo").events;
    expect(event.issues).not.toContain("moved_occurrence");
    expect(event.modifications).toEqual([
      expect.objectContaining({ original_date: "2026-09-03", date: "2026-09-05", title: "Reunião no sábado" }),
    ]);
  });

  it("uma zona por arquivo, mesmo com vários eventos nela", () => {
    const text = serializeIcs(
      [zonedEvent, { ...zonedEvent, uid: "outro@example.com", date: "2026-08-21" }],
      "Minha agenda",
      new Date("2026-08-01T12:00:00Z"),
    );
    expect(text.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
  });

  it("dois fusos diferentes rendem dois blocos", () => {
    const text = serializeIcs(
      [zonedEvent, { ...zonedEvent, uid: "lisboa@example.com", time_zone: "Europe/Lisbon" }],
      "Minha agenda",
      new Date("2026-08-01T12:00:00Z"),
    );
    expect(text.match(/BEGIN:VTIMEZONE/g)).toHaveLength(2);
    expect(text).toContain("TZID:Europe/Lisbon");
  });
});

describe("ICS — importação e exportação HTTP", () => {
  let h: Harness;
  let user: TestUser;
  let sourceId: string;

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser();
    const source = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    sourceId = source.json.source.id;
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: sourceId,
      title: "Já existe",
      date: "2026-08-04",
      start_time: "10:00",
      end_time: "11:00",
    });
  });
  afterAll(() => h.dispose());

  const content = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:duplicado@example.com",
    "SUMMARY:Já existe",
    "DTSTART:20260804T100000",
    "DTEND:20260804T110000",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:conflito@example.com",
    "SUMMARY:Outra conversa",
    "DTSTART:20260804T100000",
    "DTEND:20260804T103000",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:novo@example.com",
    "SUMMARY:Novo compromisso",
    "DTSTART;VALUE=DATE:20260805",
    "DTEND;VALUE=DATE:20260806",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  it("pré-visualiza sem gravar e diferencia duplicata de conflito", async () => {
    const preview = await h.request(user.token, "POST", "/api/agenda/ics/preview", { source_id: sourceId, content });
    expect(preview.status).toBe(200);
    expect(preview.json.counts).toEqual({ ready: 1, conflict: 1, duplicate: 1, unsupported: 0 });
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1")
          .bind(user.id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);
  });

  it("importa a seleção, ignora duplicata e respeita manter ambos", async () => {
    const result = await h.request(user.token, "POST", "/api/agenda/ics/import", {
      source_id: sourceId,
      content,
      selected_ids: ["event-0", "event-1", "event-2"],
      conflict_strategy: "keep_both",
    });
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ imported: 2, skipped_duplicates: 1, skipped_conflicts: 0 });
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1")
          .bind(user.id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(3);
    const imported = await h.db
      .prepare(
        "SELECT title, time_zone FROM agenda_events WHERE user_id = ?1 AND title IN ('Outra conversa', 'Novo compromisso') ORDER BY title",
      )
      .bind(user.id)
      .all<{ title: string; time_zone: string | null }>();
    // O evento com horário herda o fuso DA CONTA — antes vinha "UTC" porque a conta de teste
    // nascia sem fuso e o import caía nesse default. Era o bug de QA: conta brasileira importava
    // .ics e ficava com "UTC" carimbado em `agenda_events.time_zone`, um fuso que ninguém
    // escolheu e que o CONTRACTS §7 proíbe reinterpretar depois. Dia inteiro segue flutuante.
    expect(imported.results).toEqual([
      { title: "Novo compromisso", time_zone: null },
      { title: "Outra conversa", time_zone: "America/Sao_Paulo" },
    ]);
  });

  it("a segunda prévia reconhece os UIDs importados e exporta ICS", async () => {
    const preview = await h.request(user.token, "POST", "/api/agenda/ics/preview", { source_id: sourceId, content });
    expect(preview.json.counts.duplicate).toBe(3);
    const exported = await h.request(user.token, "POST", "/api/agenda/ics/export", {
      source_id: sourceId,
      scope: "all",
    });
    expect(exported.status).toBe(200);
    expect(exported.json).toContain("BEGIN:VCALENDAR");
    expect(exported.json).toContain("UID:novo@example.com");
    expect(exported.json).toContain("SUMMARY:Novo compromisso");
  });

  it("limita intervalos de exportação excessivos antes de expandir recorrências", async () => {
    const exported = await h.request(user.token, "POST", "/api/agenda/ics/export", {
      source_id: sourceId,
      scope: "range",
      from: "2026-01-01",
      to: "2028-01-01",
    });
    expect(exported.status).toBe(422);
    expect(exported.json).toEqual({ error: "invalid_range" });
  });

  it("não deixa outra conta inspecionar nem importar uma agenda alheia", async () => {
    const stranger = await h.createUser();
    expect(
      (await h.request(stranger.token, "POST", "/api/agenda/ics/preview", { source_id: sourceId, content })).status,
    ).toBe(404);
    expect(
      (
        await h.request(stranger.token, "POST", "/api/agenda/ics/import", {
          source_id: sourceId,
          content,
          selected_ids: ["event-2"],
          conflict_strategy: "skip",
        })
      ).status,
    ).toBe(404);
    expect(
      (await h.request(stranger.token, "POST", "/api/agenda/ics/export", { source_id: sourceId, scope: "all" })).status,
    ).toBe(404);
  });

  // Sem fuso alvo, importar é adivinhar a que horas o compromisso acontece. O default antigo era
  // UTC: uma conta brasileira importava e os eventos entravam três horas fora do lugar, com "UTC"
  // gravado em `agenda_events.time_zone` — um fuso que ninguém escolheu e que o CONTRACTS §7
  // proíbe reinterpretar depois. Recusar com um código próprio (409, não 404) é o que permite a
  // UI dizer "defina seu fuso" em vez de "não encontrado".
  it("recusa importar quando não há fuso alvo — nem da conta, nem da borda", async () => {
    const semFuso = await h.createUser("Sem fuso", { timeZone: null });
    const source = await h.request(semFuso.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    const semFusoSource = source.json.source.id as string;

    const preview = await h.request(semFuso.token, "POST", "/api/agenda/ics/preview", {
      source_id: semFusoSource,
      content,
    });
    expect(preview.status).toBe(409);
    expect(preview.json).toEqual({ error: "time_zone_unknown" });

    const imported = await h.request(semFuso.token, "POST", "/api/agenda/ics/import", {
      source_id: semFusoSource,
      content,
      selected_ids: ["event-1"],
      conflict_strategy: "skip",
    });
    expect(imported.status).toBe(409);
    // e nada foi gravado: recusa é recusa, não importação pela metade
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1")
          .bind(semFuso.id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });
});

// tests/agendaLeituraRapida.test.ts — a leitura da Agenda ficou mais barata (2026-08-12) e estes
// testes guardam as DUAS coisas que a otimização não pode ter quebrado:
//
//  1. o corte por data não pode sumir com nada que a pessoa deveria ver. Série (e aniversário,
//     que grava freq=yearly) fica sempre, mesmo começando anos antes da faixa pedida;
//  2. `source_ids` não pode virar porta de leitura de fonte alheia. O §9 dos CONTRACTS agora
//     mora DENTRO da consulta (subconsulta de dono-ou-membro) em vez de num sourceAccess antes
//     dela — se alguém mexer no SQL e soltar o filtro, é aqui que estoura.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

describe("agenda — leitura por faixa e por várias fontes", () => {
  let h: Harness;
  let dona: TestUser;
  let estranha: TestUser;
  let calA: string;
  let calB: string;
  let calDaEstranha: string;

  const novo = (token: string, body: Record<string, unknown>) => h.request(token, "POST", "/api/agenda/events", body);

  beforeAll(async () => {
    h = await makeHarness();
    dona = await h.createUser("Dona");
    estranha = await h.createUser("Estranha");

    const a = await h.request(dona.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    calA = a.json.source.id;
    const b = await h.request(dona.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Família",
      category_ids: [],
    });
    calB = b.json.source.id;
    const x = await h.request(estranha.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Dela",
      category_ids: [],
    });
    calDaEstranha = x.json.source.id;

    // avulso DENTRO da janela que os testes pedem
    await novo(dona.token, { source_id: calA, title: "Dentista", date: "2026-08-14" });
    // avulso muito ANTES da janela: é justamente o que o corte por data deve deixar no banco
    await novo(dona.token, { source_id: calA, title: "Mudança", date: "2024-03-02" });
    // série semanal começando ANTES da janela: tem que continuar aparecendo
    await novo(dona.token, { source_id: calA, title: "Terapia", date: "2025-01-08", recurrence: { freq: "weekly" } });
    // aniversário antigo (grava freq=yearly sozinho)
    await novo(dona.token, {
      source_id: calA,
      title: "Lia",
      event_kind: "birthday",
      birth_year: 1992,
      date: "1992-08-20",
    });
    // evento no SEGUNDO calendário, pra provar a agregação numa requisição só
    await novo(dona.token, { source_id: calB, title: "Jantar", date: "2026-08-16" });
    // evento da estranha, que jamais pode vazar
    await novo(estranha.token, { source_id: calDaEstranha, title: "Segredo dela", date: "2026-08-15" });
  });
  afterAll(() => h.dispose());

  const ler = (token: string, qs: string) => h.request(token, "GET", `/api/agenda?${qs}&from=2026-08-01&to=2026-08-31`);
  const titulos = (r: { json: { occurrences: { title: string }[] } }) =>
    [...new Set(r.json.occurrences.map((o) => o.title))].sort();

  it("série antiga e aniversário sobrevivem ao corte por data; avulso fora da faixa não vem", async () => {
    const r = await ler(dona.token, `source_id=${calA}`);
    expect(r.status).toBe(200);
    // "Mudança" (2024) fica de fora porque é avulso; "Terapia" (série de 2025) e "Lia" (1992) entram
    expect(titulos(r)).toEqual(["Dentista", "Lia", "Terapia"]);
    // a série rende várias ocorrências dentro do mês, não uma só
    expect(r.json.occurrences.filter((o: { title: string }) => o.title === "Terapia").length).toBeGreaterThan(3);
  });

  it("source_ids traz os dois calendários numa requisição só", async () => {
    const r = await ler(dona.token, `source_ids=${calA},${calB}`);
    expect(r.status).toBe(200);
    expect(titulos(r)).toEqual(["Dentista", "Jantar", "Lia", "Terapia"]);
  });

  it("§9: pedir a fonte de outra conta em source_ids não devolve nada dela", async () => {
    const r = await ler(dona.token, `source_ids=${calA},${calDaEstranha}`);
    expect(r.status).toBe(200);
    expect(titulos(r)).not.toContain("Segredo dela");
    expect(titulos(r)).toEqual(["Dentista", "Lia", "Terapia"]);

    // e a estranha também não alcança a agenda da dona pelo mesmo caminho
    const dela = await ler(estranha.token, `source_ids=${calA},${calDaEstranha}`);
    expect(dela.status).toBe(200);
    expect(titulos(dela)).toEqual(["Segredo dela"]);
  });

  it("§9: source_id (singular) de outra conta continua 404, sem dizer que existe", async () => {
    const r = await ler(dona.token, `source_id=${calDaEstranha}`);
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("not_found");
  });

  it("fonte inexistente segue 404 e lista vazia segue 400", async () => {
    expect((await ler(dona.token, "source_id=nao-existe")).status).toBe(404);
    expect((await ler(dona.token, "source_ids=")).status).toBe(400);
  });

  it("lista de fontes forjada, longa demais, é recusada em vez de virar IN(...) gigante", async () => {
    const muitas = Array.from({ length: 500 }, (_, i) => `f${i}`).join(",");
    expect((await ler(dona.token, `source_ids=${muitas}`)).status).toBe(422);
  });
});

// A série ANTIGA que sumia sozinha. O passo da expansão começava no início da série e andava de
// dia em dia até a janela: passando de HARD_CAP=10.000 dias (~27 anos) ele desistia no meio do
// caminho e a série simplesmente não aparecia — sem erro, sem aviso. Não vinha pela UI (que grava
// aniversário no ano corrente), vinha por importação: .ics e Google trazem a data real.
describe("recorrência — série de décadas atrás não some da janela de hoje", () => {
  let h: Harness;
  let user: TestUser;
  let cal: string;

  beforeAll(async () => {
    h = await makeHarness();
    user = await h.createUser("Antiga");
    const src = await h.request(user.token, "POST", "/api/sources", {
      type: "calendar",
      title: "Agenda",
      category_ids: [],
    });
    cal = src.json.source.id;
  });
  afterAll(() => h.dispose());

  it("aniversário com a data real de 1950 aparece em 2026", async () => {
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: cal,
      title: "Vovó",
      event_kind: "birthday",
      birth_year: 1950,
      date: "1950-04-09",
    });
    const r = await h.request(user.token, "GET", `/api/agenda?source_id=${cal}&from=2026-04-01&to=2026-04-30`);
    expect(r.status).toBe(200);
    expect(r.json.occurrences).toEqual([
      expect.objectContaining({ date: "2026-04-09", title: "Vovó", event_kind: "birthday" }),
    ]);
  });

  it("série semanal de 1990 continua caindo nos dias certos em 2026", async () => {
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: cal,
      title: "Coral",
      date: "1990-01-03",
      recurrence: { freq: "weekly" }, // quarta-feira
    });
    const r = await h.request(user.token, "GET", `/api/agenda?source_id=${cal}&from=2026-06-01&to=2026-06-30`);
    const coral = r.json.occurrences
      .filter((o: { title: string }) => o.title === "Coral")
      .map((o: { date: string }) => o.date);
    // junho/2026: as quartas são 3, 10, 17 e 24
    expect(coral).toEqual(["2026-06-03", "2026-06-10", "2026-06-17", "2026-06-24"]);
  });
});

// `scope=calendars` é o que mata a CASCATA: o cliente não precisa mais esperar /sources dizer os
// ids pra só então pedir a agenda. Como o recorte passou a ser por TIPO, e não por lista, o §9
// tem que continuar valendo — é o que estes testes cobram.
describe("agenda — scope=calendars (o servidor decide o escopo)", () => {
  let h: Harness;
  let dona: TestUser;
  let estranha: TestUser;

  beforeAll(async () => {
    h = await makeHarness();
    dona = await h.createUser("DonaScope");
    estranha = await h.createUser("EstranhaScope");

    const mk = async (u: TestUser, tipo: string, titulo: string) =>
      (await h.request(u.token, "POST", "/api/sources", { type: tipo, title: titulo, category_ids: [] })).json.source
        .id;
    const ev = (u: TestUser, sid: string, title: string, date: string) =>
      h.request(u.token, "POST", "/api/agenda/events", { source_id: sid, title, date });

    const c1 = await mk(dona, "calendar", "Agenda");
    const c2 = await mk(dona, "calendar", "Família");
    await mk(dona, "tasks", "Tarefas"); // fonte que NÃO é calendário: não pode entrar no escopo
    const dela = await mk(estranha, "calendar", "Dela");

    await ev(dona, c1, "Dentista", "2026-08-14");
    await ev(dona, c2, "Jantar", "2026-08-16");
    await ev(estranha, dela, "Segredo dela", "2026-08-15");
  });
  afterAll(() => h.dispose());

  const ler = (u: TestUser) => h.request(u.token, "GET", "/api/agenda?scope=calendars&from=2026-08-01&to=2026-08-31");

  it("traz todos os meus calendários sem eu dizer quais", async () => {
    const r = await ler(dona);
    expect(r.status).toBe(200);
    expect(r.json.occurrences.map((o: { title: string }) => o.title).sort()).toEqual(["Dentista", "Jantar"]);
  });

  it("§9: não vaza a agenda de outra conta, nem com a mesma faixa", async () => {
    expect((await ler(dona)).json.occurrences.map((o: { title: string }) => o.title)).not.toContain("Segredo dela");
    expect((await ler(estranha)).json.occurrences.map((o: { title: string }) => o.title)).toEqual(["Segredo dela"]);
  });

  it("sem faixa continua 400, mesmo com scope", async () => {
    expect((await h.request(dona.token, "GET", "/api/agenda?scope=calendars")).status).toBe(400);
  });

  it("faixa forjada continua 422, mesmo com scope", async () => {
    expect(
      (await h.request(dona.token, "GET", "/api/agenda?scope=calendars&from=2026-01-01&to=9999-12-31")).status,
    ).toBe(422);
  });
});

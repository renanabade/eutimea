// tests/dumpSemTextoClaro.test.ts — TESTE DE ACEITE (docs/ENCRYPTION.md): a tradução literal da
// queixa que abriu tudo isto — o dono abriu o console do D1 e leu compromissos reais de usuários
// reais. Aqui:
//   1. povoa TODAS as tabelas de Classe C com marcadores únicos e reconhecíveis (via API — já
//      nasce cifrado — e também via INSERT direto simulando linhas LEGADAS pré-cifra, pra provar
//      que o backfill de fato converte, não só que a escrita nova já nasce cifrada);
//   2. roda o backfill consolidado (POST /api/enc/backfill);
//   3. VARRE O BANCO INTEIRO por INTROSPECÇÃO — sqlite_master lista as tabelas, PRAGMA table_info
//      lista as colunas de cada uma — nunca uma lista fixa que envelhece — e afirma que NENHUM
//      marcador aparece em texto claro em coluna nenhuma. A mensagem de falha nomeia tabela+coluna;
//   4. confirma que a API continua devolvendo TODOS os textos originais (cifrar sem quebrar o
//      produto é tão importante quanto não vazar — ENCRYPTION.md).
//
// As exceções históricas dentro de `sources.config_json` também entram na varredura: rótulos de
// seções de Tarefas (0025) e textos da grade de Estudos (0041) são separados da estrutura antes
// da gravação. O teste planta marcadores nos dois caminhos para impedir que voltem ao JSON claro.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");
const MARK = (suffix: string) => `ZZMARCA-${suffix}-8f2a`;

/** Varre TODO o banco por introspecção (nunca lista fixa) e devolve as linhas onde algum dos
 *  `marks` aparece em texto claro — com tabela+coluna+trecho do valor, pra falha ser acionável. */
async function scanForPlaintext(h: Harness, marks: string[]): Promise<string[]> {
  const tables = await h.db
    // As tabelas `_cf_*` pertencem ao próprio D1 e não são legíveis pela aplicação.
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '_cf_?*'",
    )
    .all<{ name: string }>();

  const leaks: string[] = [];
  for (const { name: table } of tables.results) {
    // `SELECT *` preserva as chaves de cada linha, então dispensa PRAGMA (bloqueado pelo
    // D1 atual) sem deixar qualquer coluna fora da varredura.
    const quotedTable = `"${table.replaceAll('"', '""')}"`;
    const rows = await h.db.prepare(`SELECT * FROM ${quotedTable}`).all<Record<string, unknown>>();
    for (const row of rows.results) {
      for (const [col, val] of Object.entries(row)) {
        if (typeof val !== "string") continue;
        for (const mark of marks) {
          if (val.includes(mark)) {
            leaks.push(`${table}.${col} vazou "${mark}" em texto claro (valor: ${JSON.stringify(val).slice(0, 160)})`);
          }
        }
      }
    }
  }
  return leaks;
}

describe("Teste de aceite · nenhum texto claro sobrevive no banco (docs/ENCRYPTION.md)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("encrypts source-free books and shelves and exports their own tables", async () => {
    const user = await h.createUser("Leitura própria sintética"),
      book = crypto.randomUUID(),
      shelf = crypto.randomUUID();
    const marks = [MARK("native-book"), MARK("native-author"), MARK("native-tag"), MARK("native-shelf")];
    const send = (type: string, id: string, data: unknown) =>
      h.request(user.token, "POST", "/api/reading/library/operations", {
        type,
        id,
        data,
        operation_id: crypto.randomUUID(),
        base_version: null,
      });
    expect((await send("shelf.create", shelf, { title: marks[3], area_ids: [] })).status).toBe(200);
    expect(
      (
        await send("book.create", book, {
          title: marks[0],
          payload: { author: marks[1], reading_tags: [marks[2]] },
          shelf_ids: [shelf],
        })
      ).status,
    ).toBe(200);
    expect(await scanForPlaintext(h, marks)).toEqual([]);
    const exported = (await h.request(user.token, "GET", "/api/auth/export")).json;
    expect(exported.reading_books[0].title).toBe(marks[0]);
    expect(JSON.parse(exported.reading_books[0].payload_json)).toMatchObject({
      author: marks[1],
      reading_tags: [marks[2]],
    });
    expect(exported.reading_shelves[0].title).toBe(marks[3]);
    expect((await h.request(user.token, "GET", "/api/sources")).json.sources).toEqual([]);
    await h.request(user.token, "DELETE", "/api/auth/me", {}, { "X-Eutimea-Account": user.id });
    expect(await h.db.prepare("SELECT id FROM reading_books WHERE user_id=?1").bind(user.id).first()).toBeNull();
  });

  it("encrypts reading category labels and returns them in the personal export", async () => {
    const user = await h.createUser("Categorias sintéticas");
    const source = await h.request(user.token, "POST", "/api/sources", {
      type: "reading_list",
      title: "Acervo sintético",
    });
    const tags = [MARK("categoria-leitura"), MARK("segunda-categoria-leitura")];
    const created = await h.request(user.token, "POST", `/api/sources/${source.json.source.id}/items`, {
      title: "Livro sintético",
      payload: { reading_tags: tags },
    });
    expect(created.status).toBe(201);
    expect(await scanForPlaintext(h, tags)).toEqual([]);
    const exported = await h.request(user.token, "GET", "/api/auth/export");
    const row = exported.json.items.find((i: { id: string }) => i.id === created.json.item.id);
    expect(JSON.parse(row.payload_json).reading_tags).toEqual(tags);
  });

  it("encrypts Notebook image chunks and lists them in the personal export", async () => {
    const user = await h.createUser("Imagens sintéticas");
    const page = (await h.request(user.token, "POST", "/api/writing", { kind: "page", title: "Álbum" })).json.page;
    // O marcador vai dentro do próprio base64 (só letras e números, válido no schema).
    const mark = "ZZMARCAimagemCaderno8f2a";
    const up = await h.request(user.token, "POST", `/api/writing/${page.id}/images`, {
      mime: "image/png",
      data: mark.repeat(4),
    });
    expect(up.status).toBe(201);
    expect(await scanForPlaintext(h, [mark])).toEqual([]);
    const exported = await h.request(user.token, "GET", "/api/auth/export");
    expect(exported.json.note_images).toEqual([
      expect.objectContaining({
        id: up.json.id,
        page_id: page.id,
        mime: "image/png",
        download: `/api/writing/images/${up.json.id}`,
      }),
    ]);
  });

  it("retains a removed Rhythm name encrypted under its original item context", async () => {
    const user = await h.createUser("Histórico sintético");
    const source = await h.request(user.token, "POST", "/api/sources", {
      type: "rhythm",
      title: "Synthetic retention",
    });
    const item = await h.request(user.token, "POST", `/api/sources/${source.json.source.id}/items`, {
      title: MARK("ritmo-removido"),
      payload: { dow: [1] },
    });
    const itemId = item.json.item.id;
    const before = await h.db
      .prepare("SELECT title_enc FROM source_items WHERE id=?1")
      .bind(itemId)
      .first<{ title_enc: string }>();
    expect(
      (await h.request(user.token, "DELETE", `/api/sources/${source.json.source.id}/items/${itemId}`)).status,
    ).toBe(200);
    expect(
      await h.db
        .prepare("SELECT title,title_enc,enc FROM statistics_rhythm_item_names WHERE id=?1 AND user_id=?2")
        .bind(itemId, user.id)
        .first(),
    ).toEqual({ title: "", title_enc: before!.title_enc, enc: 1 });
    expect(await scanForPlaintext(h, [MARK("ritmo-removido")])).toEqual([]);
    const exported = await h.request(user.token, "GET", "/api/auth/export");
    expect(exported.json.statistics_rhythm_item_names[0]).toMatchObject({
      id: itemId,
      title: MARK("ritmo-removido"),
      title_enc: null,
    });
  });

  it("does not retain plaintext names from pre-encryption legacy items", async () => {
    const user = await h.createUser("Histórico legado sintético");
    const source = await h.request(user.token, "POST", "/api/sources", {
      type: "rhythm",
      title: "Synthetic legacy history",
    });
    const itemId = crypto.randomUUID();
    await h.db
      .prepare(
        "INSERT INTO source_items(id,source_id,user_id,title,payload_json,position,enc) VALUES(?1,?2,?3,?4,'{\"dow\":[1]}',0,0)",
      )
      .bind(itemId, source.json.source.id, user.id, MARK("ritmo-legado-removido"))
      .run();
    expect(
      (await h.request(user.token, "DELETE", `/api/sources/${source.json.source.id}/items/${itemId}`)).status,
    ).toBe(200);
    expect(await scanForPlaintext(h, [MARK("ritmo-legado-removido")])).toEqual([]);
    expect(
      await h.db
        .prepare("SELECT * FROM statistics_rhythm_item_names WHERE id=?1 AND user_id=?2")
        .bind(itemId, user.id)
        .first(),
    ).toBeNull();
  });

  it("inclui título, fala pessoal e resposta persistida da Assistente na varredura do dump", async () => {
    const user = await h.createUser("Conversa sintética");
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), user.id)
      .run();
    const created = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    expect(created.status).toBe(201);
    const id = created.json.conversation.id;
    const reply = MARK("assistente-resposta");
    const sent = await h.requestWithEnv(
      { AI: { run: async () => ({ choices: [{ message: { content: reply, tool_calls: [] } }] }) } },
      user.token,
      "POST",
      "/api/assistant/chat",
      {
        conversation_id: id,
        request_id: crypto.randomUUID(),
        message: `Como está minha semana? ${MARK("assistente-usuario")}`,
      },
    );
    expect(sent.status).toBe(200);
    expect(
      (await h.request(user.token, "PATCH", `/api/assistant/conversations/${id}`, { title: MARK("assistente-titulo") }))
        .status,
    ).toBe(200);
    expect(await scanForPlaintext(h, [reply, MARK("assistente-usuario"), MARK("assistente-titulo")])).toEqual([]);
    const loaded = await h.request(user.token, "GET", `/api/assistant/conversations/${id}`);
    expect(loaded.json.conversation.title).toBe(MARK("assistente-titulo"));
    expect(loaded.json.messages[1].content).toBe(reply);
  });

  it(
    "povoa toda a Classe C (API + legado), roda o backfill, varre o banco inteiro — zero marcador em claro; API devolve tudo certo",
    async () => {
      const user = await h.createUser("Marca");

      // --- 1a) POVOA via API — já nasce cifrado, CONTENT_KEK ligado desde o início do harness ---
      const note = await h.request(user.token, "POST", "/api/writing", {
        kind: "page",
        title: MARK("nota-titulo"),
        body: MARK("nota-corpo"),
      });
      expect(note.status).toBe(201);

      const calSrc = await h.request(user.token, "POST", "/api/sources", {
        type: "calendar",
        title: MARK("agenda-fonte"),
        category_ids: [],
      });
      expect(calSrc.status).toBe(201);
      const calSourceId = calSrc.json.source.id as string;

      const event = await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: calSourceId,
        title: MARK("evento"),
        date: "2026-08-03",
        recurrence: { freq: "weekly" },
      });
      expect(event.status).toBe(201);
      const seriesId = event.json.event.series_id as string;

      const exception = await h.request(user.token, "POST", "/api/agenda/exceptions", {
        series_id: seriesId,
        original_date: "2026-08-10",
        action: "modify",
        payload: { title: MARK("excecao"), all_day: false, start_time: "09:00" },
      });
      expect(exception.status).toBe(200);

      const listSrc = await h.request(user.token, "POST", "/api/sources", {
        type: "list",
        title: MARK("fonte"),
        category_ids: [],
      });
      expect(listSrc.status).toBe(201);
      const sourceId = listSrc.json.source.id as string;

      const item = await h.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
        title: MARK("item-titulo"),
        payload: { note: MARK("item-nota") },
      });
      expect(item.status).toBe(201);
      const itemId = item.json.item.id as string;

      const category = await h.request(user.token, "POST", "/api/categories", { name: MARK("categoria") });
      expect(category.status).toBe(201);
      const categoryId = category.json.category.id as string;

      const scenario = await h.request(user.token, "POST", "/api/scenarios", {
        name: MARK("rotina"),
        mode: "blank",
        today: "2026-08-01",
      });
      expect(scenario.status).toBe(201);
      const scenarioId = scenario.json.scenario.id as string;

      // 0025 (migrations/0025_tasks_section_id.sql): o NOME de seção de Tarefas era a ÚLTIMA
      // exceção conhecida — worker/lib/sourceCrypto.ts explicava o porquê antes de fechada. Planta
      // o marcador COMO NOME DE SEÇÃO (o cliente atualizado manda {id,label}) — a escrita cifra o
      // rótulo na hora, `config_json` só guarda o id opaco.
      const tasksSrc = await h.request(user.token, "POST", "/api/sources", {
        type: "tasks",
        title: MARK("tarefas-fonte"),
        category_ids: [],
      });
      expect(tasksSrc.status).toBe(201);
      const tasksSrcId = tasksSrc.json.source.id as string;
      const tasksPatch = await h.request(user.token, "PATCH", `/api/sources/${tasksSrcId}`, {
        config: { sections: [{ id: "sec_teste_marca", label: MARK("secao") }] },
      });
      expect(tasksPatch.status).toBe(200);
      const taskItem = await h.request(user.token, "POST", `/api/sources/${tasksSrcId}/items`, {
        title: MARK("tarefa-titulo"),
        kind: "task",
        payload: { section: "sec_teste_marca", state: "active" },
      });
      expect(taskItem.status).toBe(201);
      const taskItemId = taskItem.json.item.id as string;

      // 0041: a grade continua estrutural em config.classes, mas rótulo/sala e nomes personalizados
      // são Classe C e saem de config_json antes da gravação.
      const plannerSrc = await h.request(user.token, "POST", "/api/sources", {
        type: "planner",
        title: MARK("estudos-fonte"),
        category_ids: [],
        config: {
          disciplines: [{ key: "disc_marca", label: MARK("disciplina"), color: "#334455", period: "per_marca" }],
          periods: [{ id: "per_marca", label: MARK("periodo"), start: "2026-08-01", end: "2026-12-20" }],
          classes: [
            {
              id: "aula_marca",
              discipline: "disc_marca",
              weekday: 2,
              start: "10:00",
              end: "11:00",
              room: MARK("sala"),
            },
          ],
          study_unit: "custom",
          study_unit_custom: MARK("unidade"),
          study_period: "semester",
          study_period_custom: "",
        },
      });
      expect(plannerSrc.status).toBe(201);
      const plannerSrcId = plannerSrc.json.source.id as string;

      // marcadores que a ESCRITA (não o backfill) tem que já ter cifrado na hora — varre AQUI,
      // ANTES de rodar o backfill: se essa varredura rodasse só depois do backfill, um regresso no
      // caminho de ESCRITA (ex.: alguém tira o encryptName de uma rota) passaria despercebido —
      // o backfill (que varre `WHERE enc = 0` da própria tabela) acabaria convertendo por trás e
      // escondendo o bug. Isolar esta varredura ANTES prova que a escrita cifra por si só.
      const liveMarks = [
        MARK("nota-titulo"),
        MARK("nota-corpo"),
        MARK("agenda-fonte"),
        MARK("evento"),
        MARK("excecao"),
        MARK("fonte"),
        MARK("item-titulo"),
        MARK("item-nota"),
        MARK("categoria"),
        MARK("rotina"),
        MARK("tarefas-fonte"),
        MARK("tarefa-titulo"),
        MARK("secao"),
        MARK("estudos-fonte"),
        MARK("disciplina"),
        MARK("sala"),
        MARK("unidade"),
        MARK("periodo"),
      ];
      const leaksAntesDoBackfill = await scanForPlaintext(h, liveMarks);
      expect(
        leaksAntesDoBackfill,
        `escrita NÃO cifrou na hora (antes de qualquer backfill):\n${leaksAntesDoBackfill.join("\n")}`,
      ).toEqual([]);

      // --- 1b) SIMULA LINHAS LEGADAS (existiam ANTES de CONTENT_KEK ligar) para as 4 tabelas que
      // esta fatia conectou — sem isto o teste só provaria "escrita nova nasce cifrada" (já coberto
      // à parte pelos testes de cada rota); aqui prova que o BACKFILL de fato converte.
      const legacySourceId = crypto.randomUUID();
      await h.db
        .prepare(
          "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1,?2,'list',?3,'{}',50)",
        )
        .bind(legacySourceId, user.id, MARK("fonte-legado"))
        .run();

      const legacyItemId = crypto.randomUUID();
      await h.db
        .prepare(
          "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position) VALUES (?1,?2,?3,?4,?5,0)",
        )
        .bind(
          legacyItemId,
          legacySourceId,
          user.id,
          MARK("item-legado"),
          JSON.stringify({ note: MARK("item-legado-nota") }),
        )
        .run();

      const legacyCatId = crypto.randomUUID();
      await h.db
        .prepare("INSERT INTO categories (id, user_id, name, position) VALUES (?1,?2,?3,50)")
        .bind(legacyCatId, user.id, MARK("categoria-legado"))
        .run();

      const legacyScenId = crypto.randomUUID();
      await h.db
        .prepare("INSERT INTO scenarios (id, user_id, name, position) VALUES (?1,?2,?3,50)")
        .bind(legacyScenId, user.id, MARK("rotina-legado"))
        .run();

      // 0025 · fonte `tasks` LEGADA (como uma conta que nasceu ANTES desta migration): o NOME da
      // seção mora DIRETO em `config.sections`/`section_links` e em `payload.section` do item — é
      // exatamente o buraco que 0023 documentou e deixou pendente. Prova que o backfill fecha isto.
      const legacyTasksSrcId = crypto.randomUUID();
      await h.db
        .prepare(
          "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1,?2,'tasks',?3,?4,51)",
        )
        .bind(
          legacyTasksSrcId,
          user.id,
          "A fazer (legado)",
          JSON.stringify({ sections: [MARK("secao-legado")], section_links: { [MARK("secao-legado")]: legacyCatId } }),
        )
        .run();
      const legacyTaskItemId = crypto.randomUUID();
      await h.db
        .prepare(
          "INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES (?1,?2,?3,'task',?4,?5,0)",
        )
        .bind(
          legacyTaskItemId,
          legacyTasksSrcId,
          user.id,
          MARK("tarefa-legado"),
          JSON.stringify({ section: MARK("secao-legado"), state: "active" }),
        )
        .run();

      // --- 2) BACKFILL consolidado -------------------------------------------------------------
      const backfill = await h.request(user.token, "POST", "/api/enc/backfill");
      expect(backfill.status).toBe(200);
      expect(backfill.json.remaining).toBe(0);
      // as 4 linhas "legado" entram na contagem convertida (as demais já nasceram enc=1 — a guarda
      // `WHERE enc = 0` do backfill não as encontra, e está certo que não as encontre).
      expect(backfill.json.by_table.converted.sources).toBeGreaterThanOrEqual(1);
      expect(backfill.json.by_table.converted.source_items).toBeGreaterThanOrEqual(1);
      expect(backfill.json.by_table.converted.categories).toBeGreaterThanOrEqual(1);
      expect(backfill.json.by_table.converted.scenarios).toBeGreaterThanOrEqual(1);
      // 0025: a fonte `tasks` legada converteu sections/section_links de NOME pra ID
      expect(backfill.json.by_table.converted.tasks_sections).toBeGreaterThanOrEqual(1);

      // idempotente: rodar de novo não acha mais nada
      const second = await h.request(user.token, "POST", "/api/enc/backfill");
      expect(second.status).toBe(200);
      expect(second.json.converted).toBe(0);
      expect(second.json.remaining).toBe(0);

      // confirma que as linhas "legado" REALMENTE viraram cifradas (senão a varredura abaixo não
      // provaria nada sobre o backfill, só sobre a escrita nova)
      const legacySrcRow = await h.db
        .prepare("SELECT enc, title FROM sources WHERE id = ?1")
        .bind(legacySourceId)
        .first<{ enc: number; title: string }>();
      expect(legacySrcRow!.enc).toBe(1);
      expect(legacySrcRow!.title).toBe("");

      // --- 3) VARREDURA por introspecção: TODA tabela, TODA coluna, sem lista fixa ------------
      const legacyMarks = [
        MARK("fonte-legado"),
        MARK("item-legado"),
        MARK("item-legado-nota"),
        MARK("categoria-legado"),
        MARK("rotina-legado"),
        MARK("secao-legado"),
        MARK("tarefa-legado"),
      ];
      const leaks = await scanForPlaintext(h, [...liveMarks, ...legacyMarks]);
      expect(leaks, `vazamento de Classe C em texto claro:\n${leaks.join("\n")}`).toEqual([]);

      // --- 4) API continua devolvendo os textos originais (cifrar sem quebrar o produto) -------
      const notes = await h.request(user.token, "GET", "/api/writing");
      const n = (notes.json.pages as any[]).find((p) => p.id === note.json.page.id);
      expect(n.title).toBe(MARK("nota-titulo"));
      expect(n.body).toBe(MARK("nota-corpo"));

      const agenda = await h.request(
        user.token,
        "GET",
        `/api/agenda?source_id=${calSourceId}&from=2026-08-01&to=2026-08-31`,
      );
      const occs = agenda.json.occurrences as any[];
      expect(occs.some((o) => o.title === MARK("evento"))).toBe(true);
      expect(occs.some((o) => o.title === MARK("excecao"))).toBe(true);

      const srcs = await h.request(user.token, "GET", "/api/sources?include_retired=1");
      const srcList = srcs.json.sources as any[];
      const gotSource = srcList.find((s) => s.id === sourceId);
      expect(gotSource.title).toBe(MARK("fonte"));
      const gotItem = gotSource.items.find((it: any) => it.id === itemId);
      expect(gotItem.title).toBe(MARK("item-titulo"));
      expect(gotItem.payload.note).toBe(MARK("item-nota"));

      const legacySrc = srcList.find((s) => s.id === legacySourceId);
      expect(legacySrc.title).toBe(MARK("fonte-legado"));
      const legacyItem = legacySrc.items.find((it: any) => it.id === legacyItemId);
      expect(legacyItem.title).toBe(MARK("item-legado"));
      expect(legacyItem.payload.note).toBe(MARK("item-legado-nota"));

      // 0025: o NOME DE SEÇÃO continua legível pela API dos dois lados (a fonte nascida já cifrada
      // e a legada convertida pelo backfill) — mesmo o valor em `payload.section` sendo agora um id,
      // o RÓTULO em `config.sections[].label` é o texto original, decifrado.
      const gotTasksSrc = srcList.find((s) => s.id === tasksSrcId);
      expect(gotTasksSrc.config.sections.map((s: any) => s.label)).toEqual([MARK("secao")]);
      const gotTaskItem = gotTasksSrc.items.find((it: any) => it.id === taskItemId);
      expect(gotTaskItem.title).toBe(MARK("tarefa-titulo"));
      expect(gotTaskItem.payload.section).toBe(gotTasksSrc.config.sections[0].id);

      const legacyTasksSrc = srcList.find((s) => s.id === legacyTasksSrcId);
      expect(legacyTasksSrc.config.sections.map((s: any) => s.label)).toEqual([MARK("secao-legado")]);
      const legacyTaskItem = legacyTasksSrc.items.find((it: any) => it.id === legacyTaskItemId);
      expect(legacyTaskItem.title).toBe(MARK("tarefa-legado"));
      expect(legacyTaskItem.payload.section).toBe(legacyTasksSrc.config.sections[0].id);
      // o vínculo por Área migrou de nome pra id, sem perder o alvo
      expect(legacyTasksSrc.config.section_links[legacyTasksSrc.config.sections[0].id]).toBe(legacyCatId);

      const gotPlannerSrc = srcList.find((s) => s.id === plannerSrcId);
      expect(gotPlannerSrc.config.disciplines[0].label).toBe(MARK("disciplina"));
      expect(gotPlannerSrc.config.classes[0].room).toBe(MARK("sala"));
      expect(gotPlannerSrc.config.study_unit_custom).toBe(MARK("unidade"));

      const cats = await h.request(user.token, "GET", "/api/categories");
      const catList = cats.json.categories as any[];
      expect(catList.find((c) => c.id === categoryId)?.name).toBe(MARK("categoria"));
      expect(catList.find((c) => c.id === legacyCatId)?.name).toBe(MARK("categoria-legado"));

      const scens = await h.request(user.token, "GET", "/api/scenarios");
      const scenList = scens.json.scenarios as any[];
      expect(scenList.find((s) => s.id === scenarioId)?.name).toBe(MARK("rotina"));
      expect(scenList.find((s) => s.id === legacyScenId)?.name).toBe(MARK("rotina-legado"));

      // export (LGPD) também precisa continuar legível
      const exported = await h.request(user.token, "GET", "/api/auth/export");
      expect(exported.status).toBe(200);
      expect((exported.json.notes as any[]).some((x: any) => x.title === MARK("nota-titulo"))).toBe(true);
      expect((exported.json.sources as any[]).some((x: any) => x.title === MARK("fonte"))).toBe(true);
      expect((exported.json.sources as any[]).some((x: any) => x.title === MARK("fonte-legado"))).toBe(true);
      expect((exported.json.items as any[]).some((x: any) => x.title === MARK("item-titulo"))).toBe(true);
      expect((exported.json.categories as any[]).some((x: any) => x.name === MARK("categoria"))).toBe(true);
      expect((exported.json.scenarios as any[]).some((x: any) => x.name === MARK("rotina"))).toBe(true);
      // 0025: o export também decora sections[] com o rótulo legível (senão o JSON baixado pela
      // pessoa mostraria só o id opaco "sec_..." — quebraria a promessa "seus dados saem legíveis"
      // no exato dia em que a cifra ligasse, igual title/name já garantem).
      const exportedTasksSrc = (exported.json.sources as any[]).find((s: any) => s.id === tasksSrcId);
      const exportedTasksConfig = JSON.parse(exportedTasksSrc.config_json);
      expect(exportedTasksConfig.sections.map((s: any) => s.label)).toEqual([MARK("secao")]);
      const exportedLegacyTasksSrc = (exported.json.sources as any[]).find((s: any) => s.id === legacyTasksSrcId);
      const exportedLegacyTasksConfig = JSON.parse(exportedLegacyTasksSrc.config_json);
      expect(exportedLegacyTasksConfig.sections.map((s: any) => s.label)).toEqual([MARK("secao-legado")]);
      const exportedPlannerSrc = (exported.json.sources as any[]).find((s: any) => s.id === plannerSrcId);
      const exportedPlannerConfig = JSON.parse(exportedPlannerSrc.config_json);
      expect(exportedPlannerConfig.disciplines[0].label).toBe(MARK("disciplina"));
      expect(exportedPlannerConfig.classes[0].room).toBe(MARK("sala"));
      expect(exportedPlannerConfig.study_unit_custom).toBe(MARK("unidade"));
      // O percurso inclui escritas, backfill, varredura e exportação. No Miniflare,
      // as consultas cruzam processos e excedem 20s; a suíte SQLite mantém seu teto.
    },
    process.env.EUT_TEST_D1 === "miniflare" ? 60_000 : 20_000,
  );
});

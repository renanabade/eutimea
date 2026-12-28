// tests/assistantOperate.test.ts — o Assistente de Rotina PRECISA operar o eutimea, não só
// explicar onde clicar (rodada 2026-08-31). Cada teste aqui prova um SIDE EFFECT real em D1 —
// não a resposta em texto do modelo (que é mockado) — porque "a tool disse sucesso" não é prova
// de nada; só o banco é.

import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
afterEach(async () => {
  await h?.dispose();
});

async function paidUser(): Promise<{ id: string; token: string }> {
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  return user;
}

function toolCallResponse(id: string, name: string, args: unknown) {
  return {
    choices: [
      { message: { content: null, tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] } },
    ],
  };
}
function finalResponse(content: string) {
  return { choices: [{ message: { content, tool_calls: [] } }] };
}
/** Mock de UM round de tool call seguido da resposta final — o loop real ainda faz uma 2ª
 * inferência pra transformar o resultado da tool em texto (tool_choice:"none"); um mock que
 * devolve SÓ a tool call quebra essa 2ª chamada (content vem null → MODEL_NO_OUTPUT). */
function singleToolMock(id: string, name: string, args: unknown, final = "Feito.") {
  let round = 0;
  return async () => {
    round += 1;
    return round === 1 ? toolCallResponse(id, name, args) : finalResponse(final);
  };
}

describe("assistant operates the product (CRUD real, not a help desk)", () => {
  it("updates a task's title and date it just found via overview", async () => {
    let round = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          round += 1;
          if (round === 1) return toolCallResponse("c1", "get_today_overview", {});
          if (round === 2)
            return toolCallResponse("c2", "update_item", {
              source_id: "tasks-1",
              item_id: "item-1",
              title: "Postar reels (revisado)",
              date: "2026-09-05",
            });
          return finalResponse("Pronto, atualizei a tarefa.");
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-1','tasks-1',?1,'task','Postar reels','{}',0,?1)",
      )
      .bind(user.id)
      .run();

    // O título novo precisa existir literalmente no pedido (assistantProvenance).
    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "mude a tarefa de postar reels para 2026-09-05 e ajuste o título para Postar reels (revisado)",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(result.json.receipt).toMatchObject({
      outcome: "complete",
      requested: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
    });

    const row = await h.db
      .prepare("SELECT title, payload_json FROM source_items WHERE id='item-1'")
      .first<{ title: string; payload_json: string }>();
    expect(JSON.parse(row!.payload_json)).toMatchObject({ date: "2026-09-05" });
    // Verbatim inclui a pontuação final do título autorizado.
    expect(row?.title).toBe("Postar reels (revisado)");
  });

  it("deletes the exact task the person named, leaving the other item untouched", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock("c1", "delete_item", { source_id: "tasks-1", item_id: "item-1" }, "Apaguei a tarefa."),
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-1','tasks-1',?1,'task','Postar reels','{}',0,?1)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-2','tasks-1',?1,'task','Outra tarefa','{}',1,?1)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague a tarefa de postar reels",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    const deleted = await h.db.prepare("SELECT id FROM source_items WHERE id='item-1'").first();
    expect(deleted).toBeNull();
    const kept = await h.db.prepare("SELECT id FROM source_items WHERE id='item-2'").first();
    expect(kept).not.toBeNull();
  });

  it("completes a task by source_key", async () => {
    h = await makeHarness({
      AI: { run: singleToolMock("c1", "complete_item", { source_key: "tasks-1|item-1|item-1" }, "Concluí a tarefa.") },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-1','tasks-1',?1,'task','Pagar conta','{}',0,?1)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "conclua a tarefa de pagar conta",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    const done = await h.db
      .prepare("SELECT done FROM completion_log WHERE source_key='tasks-1|item-1|item-1'")
      .first<{ done: number }>();
    expect(done?.done).toBe(1);
  });

  it("reopens a task that was marked done", async () => {
    h = await makeHarness({
      AI: { run: singleToolMock("c1", "reopen_item", { source_key: "tasks-1|item-1|item-1" }, "Reabri a tarefa.") },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-1','tasks-1',?1,'task','Pagar conta','{}',0,?1)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO completion_log (source_key,user_id,source_id,scope_key,done,completed_at,updated_at) VALUES ('tasks-1|item-1|item-1',?1,'tasks-1','item-1',1,datetime('now'),datetime('now'))",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "reabra a tarefa de pagar conta, marquei sem querer",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    const row = await h.db
      .prepare("SELECT source_key FROM completion_log WHERE source_key='tasks-1|item-1|item-1'")
      .first();
    expect(row).toBeNull();
  });

  it("deletes a recurring event's WHOLE series (+ its exceptions) with delete_event", async () => {
    h = await makeHarness({
      AI: { run: singleToolMock("c1", "delete_event", { event_id: "ev-1" }, "Apaguei a recorrência inteira.") },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('cal-1',?1,'calendar','Agenda','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_events (id,user_id,source_id,series_id,title,date,start_time,end_time,recurrence_json) VALUES ('ev-1',?1,'cal-1','ev-1','Faculdade','2026-09-01','08:00','10:00','{\"freq\":\"weekly\"}')",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_exceptions (id,user_id,series_id,original_date,action,payload_json) VALUES ('ex-1',?1,'ev-1','2026-09-08','cancel','{}')",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague a recorrência de faculdade inteira",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(await h.db.prepare("SELECT id FROM agenda_events WHERE id='ev-1'").first()).toBeNull();
    expect(await h.db.prepare("SELECT id FROM agenda_exceptions WHERE series_id='ev-1'").first()).toBeNull();
  });

  it("cancels only ONE occurrence of a recurring event, leaving the series intact", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock(
          "c1",
          "cancel_event_occurrence",
          { series_id: "ev-1", date: "2026-09-08" },
          "Removi só a ocorrência de hoje.",
        ),
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('cal-1',?1,'calendar','Agenda','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_events (id,user_id,source_id,series_id,title,date,start_time,end_time,recurrence_json) VALUES ('ev-1',?1,'cal-1','ev-1','Faculdade','2026-09-01','08:00','10:00','{\"freq\":\"weekly\"}')",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague só a ocorrência de faculdade do dia 8",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(await h.db.prepare("SELECT id FROM agenda_events WHERE id='ev-1'").first()).not.toBeNull(); // a série continua existindo
    const ex = await h.db
      .prepare("SELECT action, original_date FROM agenda_exceptions WHERE series_id='ev-1'")
      .first<{ action: string; original_date: string }>();
    expect(ex).toEqual({ action: "cancel", original_date: "2026-09-08" });
  });

  it("modifies only ONE occurrence's title/time without touching the series", async () => {
    const message = "só o dia 8, muda o horário da faculdade pra 20h";
    let call = 0;
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (_model: string, input: { response_format?: unknown }) => {
          call += 1;
          if (input.response_format)
            return finalResponse(
              JSON.stringify({
                mode: "write",
                concept: "agenda",
                explicit_write: true,
                subject: "self",
                write_request_quote: message,
                task_kind: "mutate",
                complexity: "local",
                missing_fields: [],
                scope: "focused",
                enrichment_useful: false,
                operation_hints: ["modify_event_occurrence"],
              }),
            );
          return call === 2
            ? toolCallResponse("c1", "modify_event_occurrence", {
                series_id: "ev-1",
                date: "2026-09-08",
                start_time: "20:00",
              })
            : finalResponse("Mudei o horário só desse dia.");
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('cal-1',?1,'calendar','Agenda','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_events (id,user_id,source_id,series_id,title,date,start_time,end_time,recurrence_json) VALUES ('ev-1',?1,'cal-1','ev-1','Faculdade','2026-09-01','08:00','10:00','{\"freq\":\"weekly\"}')",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message,
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(result.json.receipt).toMatchObject({
      outcome: "complete",
      requested: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
    });
    const seriesRow = await h.db
      .prepare("SELECT start_time FROM agenda_events WHERE id='ev-1'")
      .first<{ start_time: string }>();
    expect(seriesRow?.start_time).toBe("08:00"); // a série não mudou
    const ex = await h.db
      .prepare(
        "SELECT action, payload_json FROM agenda_exceptions WHERE series_id='ev-1' AND original_date='2026-09-08'",
      )
      .first<{ action: string; payload_json: string }>();
    expect(ex?.action).toBe("modify");
    expect(JSON.parse(ex!.payload_json)).toMatchObject({ start_time: "20:00" });
  });

  it("stops a recurrence from a future date on, writing recurrence.until (occurrences before it stay)", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock(
          "c1",
          "stop_event_recurrence",
          { event_id: "ev-1", from_date: "2026-09-15" },
          "Parei a recorrência a partir do dia 15.",
        ),
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('cal-1',?1,'calendar','Agenda','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_events (id,user_id,source_id,series_id,title,date,start_time,end_time,recurrence_json) VALUES ('ev-1',?1,'cal-1','ev-1','Faculdade','2026-09-01','08:00','10:00','{\"freq\":\"weekly\"}')",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "pare a recorrência de faculdade a partir de 15/09",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    const row = await h.db
      .prepare("SELECT recurrence_json FROM agenda_events WHERE id='ev-1'")
      .first<{ recurrence_json: string }>();
    expect(JSON.parse(row!.recurrence_json)).toMatchObject({ freq: "weekly", until: "2026-09-14" });
  });

  it("stopping a recurrence AT its very first occurrence deletes the whole (now-empty) series instead", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock(
          "c1",
          "stop_event_recurrence",
          { event_id: "ev-1", from_date: "2026-09-01" },
          "Apaguei a recorrência.",
        ),
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('cal-1',?1,'calendar','Agenda','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_events (id,user_id,source_id,series_id,title,date,start_time,end_time,recurrence_json) VALUES ('ev-1',?1,'cal-1','ev-1','Faculdade','2026-09-01','08:00','10:00','{\"freq\":\"weekly\"}')",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "pare a recorrência de faculdade a partir de hoje (01/09)",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(await h.db.prepare("SELECT id FROM agenda_events WHERE id='ev-1'").first()).toBeNull();
  });

  it("renames a source when the person asks explicitly", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock("c1", "rename_source", { source_id: "tasks-1", title: "Trabalho" }, "Renomeei a fonte."),
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Afazeres','{}',0)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "renomeie a fonte Afazeres para Trabalho",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    const row = await h.db.prepare("SELECT title FROM sources WHERE id='tasks-1'").first<{ title: string }>();
    expect(row?.title).toBe("Trabalho");
  });

  it("archives a whole source in one call, and never another account's source", async () => {
    h = await makeHarness({
      AI: { run: singleToolMock("c1", "archive_source", { source_id: "plan-1", archived: true }, "Arquivei.") },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('plan-1',?1,'planner','Estudos 2026.2','{}',0)",
      )
      .bind(user.id)
      .run();
    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "arquive o Estudos 2026.2",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(
      (await h.db.prepare("SELECT archived_at FROM sources WHERE id='plan-1'").first<{ archived_at: string | null }>())
        ?.archived_at,
    ).not.toBeNull();

    const stranger = await paidUser();
    await h.db.prepare("UPDATE sources SET archived_at=NULL WHERE id='plan-1'").run();
    await h.request(stranger.token, "POST", "/api/assistant/chat", {
      message: "arquive o Estudos 2026.2",
      request_id: crypto.randomUUID(),
    });
    expect(
      (await h.db.prepare("SELECT archived_at FROM sources WHERE id='plan-1'").first<{ archived_at: string | null }>())
        ?.archived_at,
    ).toBeNull();
  });

  it("executes XML-formatted tool calls instead of exposing them as an assistant reply", async () => {
    let round = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          round += 1;
          if (round === 1)
            return {
              choices: [
                {
                  message: {
                    content: [
                      "Vou criar isso agora:",
                      "<tool_call>create_task<arg_key>source_id</arg_key><arg_value>tarefas</arg_value><arg_key>title</arg_key><arg_value>Revisar aula</arg_value><arg_key>date</arg_key><arg_value>2026-09-02</arg_value></tool_call>",
                      "<tool_call>create_event<arg_key>source_id</arg_key><arg_value>agenda</arg_value><arg_key>title</arg_key><arg_value>Aula de Matemática</arg_value><arg_key>date</arg_key><arg_value>2026-09-02</arg_value><arg_key>start_time</arg_key><arg_value>08:00</arg_value></tool_call>",
                    ].join("\n"),
                    tool_calls: [],
                  },
                },
              ],
            };
          return finalResponse("Organizei suas aulas e tarefas.");
        },
      },
    });
    const user = await paidUser();
    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
        )
        .bind(user.id),
      h.db
        .prepare(
          "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('calendar-1',?1,'calendar','Agenda','{}',1)",
        )
        .bind(user.id),
    ]);

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message:
        "crie a tarefa Revisar aula em Tarefas para 2026-09-02 e o evento Aula de Matemática na Agenda em 2026-09-02 às 08:00",
      request_id: crypto.randomUUID(),
    });

    expect(result).toMatchObject({ status: 200, json: { message: "Organizei suas aulas e tarefas.", tool_calls: 2 } });
    expect(result.json.receipt).toMatchObject({
      outcome: "complete",
      requested: 2,
      succeeded: 2,
      failed: 0,
      skipped: 0,
    });
    expect(
      await h.db.prepare("SELECT title FROM source_items WHERE source_id='tasks-1'").first<{ title: string }>(),
    ).toEqual({ title: "Revisar aula" });
    expect(
      await h.db
        .prepare("SELECT title, start_time FROM agenda_events WHERE source_id='calendar-1'")
        .first<{ title: string; start_time: string }>(),
    ).toEqual({ title: "Aula de Matemática", start_time: "08:00" });
  });

  it("executes an XML-formatted routine lookup with no arguments", async () => {
    let round = 0;
    let toolResultSeen: unknown;
    // Teste do fallback XML no harness legado: pedido de consulta sem verbo de escrita.
    // Com preflight, o mapa já vem carregado e get_routine_map não é oferecida para reler.
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages: Array<{ role: string; content: string }> }) => {
          round += 1;
          const toolMessage = input.messages.find((entry) => entry.role === "tool");
          if (toolMessage) toolResultSeen = JSON.parse(toolMessage.content);
          return round === 1
            ? { choices: [{ message: { content: "<tool_call>get_routine_map</tool_call>", tool_calls: [] } }] }
            : finalResponse("Posso organizar suas aulas a partir daqui.");
        },
      },
    });
    const user = await paidUser();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "consulte minhas fontes para me ajudar com as aulas",
      request_id: crypto.randomUUID(),
    });

    expect(result).toMatchObject({
      status: 200,
      json: { message: "Posso organizar suas aulas a partir daqui.", tool_calls: 1 },
    });
    expect(result.json.mutation_confirmed).toBe(false);
    expect(result.json.receipt).toMatchObject({
      outcome: "none",
      requested: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      effects: [],
    });
    expect(toolResultSeen).toMatchObject({ ok: true, data: { sources: [], complete: true } });
  });

  it("parses JSON arrays inside XML tool arguments for semantic Rhythm writes", async () => {
    const message =
      "va em Ritmo semanal e bote como só Shipclub, pq o negocio ta com TESTE IA SHIPCLUB.... e eu não quero Shipclub de TARDE, eu quero Shipclub manhã e noite todo dia.";
    let round = 0;
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (_model: string, input: { response_format?: unknown }) => {
          round += 1;
          if (input.response_format)
            return finalResponse(
              JSON.stringify({
                mode: "write",
                concept: "rhythm",
                explicit_write: true,
                subject: "self",
                write_request_quote: message,
                task_kind: "mutate",
                complexity: "local",
                missing_fields: [],
                scope: "focused",
                enrichment_useful: false,
                operation_hints: ["add_rhythm_items"],
              }),
            );
          return round === 2
            ? {
                choices: [
                  {
                    message: {
                      content:
                        '<tool_call>add_rhythm_items<arg_key>source_id</arg_key><arg_value>rhythm-1</arg_value><arg_key>items</arg_key><arg_value>[{"title":"Shipclub","moment":"manha"},{"title":"Shipclub","moment":"noite"}]</arg_value></tool_call>',
                      tool_calls: [],
                    },
                  },
                ],
              }
            : finalResponse("Pronto, deixei manhã e noite.");
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm-1',?1,'rhythm','Ritmo semanal','{}',0)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message,
      request_id: crypto.randomUUID(),
    });

    expect(result).toMatchObject({ status: 200, json: { message: "Pronto, deixei manhã e noite.", tool_calls: 1 } });
    expect(result.json.receipt).toMatchObject({
      outcome: "complete",
      requested: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
    });
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='rhythm-1'").first<{ n: number }>(),
    ).toEqual({ n: 2 });
    const rows = await h.db
      .prepare("SELECT kind,title,payload_json FROM source_items WHERE source_id='rhythm-1' ORDER BY position")
      .all<{ kind: string; title: string; payload_json: string }>();
    expect(
      rows.results.map((row) => ({ kind: row.kind, title: row.title, payload: JSON.parse(row.payload_json) })),
    ).toEqual([
      { kind: "item", title: "Shipclub", payload: { moment: "manha" } },
      { kind: "item", title: "Shipclub", payload: { moment: "noite" } },
    ]);
  });

  it("SECURITY: never lets update_item/delete_item touch another account's item, even with a valid-looking id", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock("c1", "delete_item", { source_id: "victim-source", item_id: "victim-item" }, "Apaguei."),
      },
    });
    const attacker = await paidUser();
    const victim = await h.createUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('victim-source',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(victim.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('victim-item','victim-source',?1,'task','Segredo da vítima','{}',0,?1)",
      )
      .bind(victim.id)
      .run();

    const result = await h.request(attacker.token, "POST", "/api/assistant/chat", {
      message: "apague essa tarefa",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(await h.db.prepare("SELECT id FROM source_items WHERE id='victim-item'").first()).not.toBeNull();
  });

  it("SECURITY: never lets delete_event touch another account's event", async () => {
    h = await makeHarness({
      AI: { run: singleToolMock("c1", "delete_event", { event_id: "victim-event" }, "Apaguei o evento.") },
    });
    const attacker = await paidUser();
    const victim = await h.createUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('victim-cal',?1,'calendar','Agenda','{}',0)",
      )
      .bind(victim.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO agenda_events (id,user_id,source_id,series_id,title,date) VALUES ('victim-event',?1,'victim-cal','victim-event','Segredo','2026-09-01')",
      )
      .bind(victim.id)
      .run();

    const result = await h.request(attacker.token, "POST", "/api/assistant/chat", {
      message: "apague esse evento",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(await h.db.prepare("SELECT id FROM agenda_events WHERE id='victim-event'").first()).not.toBeNull();
  });

  it("SECURITY: a mutating tool is refused (write_not_authorized) when the person's own message has no mutation verb", async () => {
    let toolResultSeen: string | null = null;
    let round = 0;
    h = await makeHarness({
      AI: {
        run: async (_m: string, input: { messages: Array<{ role: string; content: string }> }) => {
          round += 1;
          if (round === 1) return toolCallResponse("c1", "delete_item", { source_id: "tasks-1", item_id: "item-1" });
          const toolMsg = input.messages.find((m) => m.role === "tool");
          toolResultSeen = toolMsg?.content ?? null;
          return finalResponse("Não entendi o pedido.");
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-1','tasks-1',?1,'task','Pagar conta','{}',0,?1)",
      )
      .bind(user.id)
      .run();

    // mensagem puramente informativa — nenhum verbo de mutação — mesmo que o modelo (mockado,
    // hostil de propósito) decida chamar delete_item de qualquer jeito.
    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "o que eu tenho pra fazer essa semana?",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(toolResultSeen).toContain("write_not_authorized");
    expect(await h.db.prepare("SELECT id FROM source_items WHERE id='item-1'").first()).not.toBeNull();
  });

  it("ERROR: a failed tool (item not found) is reported to the model as ok:false, never faked as success", async () => {
    let toolResultSeen: string | null = null;
    let round = 0;
    h = await makeHarness({
      AI: {
        run: async (_m: string, input: { messages: Array<{ role: string; content: string }> }) => {
          round += 1;
          if (round === 1)
            return toolCallResponse("c1", "delete_item", { source_id: "tasks-1", item_id: "does-not-exist" });
          const toolMsg = input.messages.find((m) => m.role === "tool");
          toolResultSeen = toolMsg?.content ?? null;
          return finalResponse("Não achei essa tarefa.");
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague a tarefa X",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(toolResultSeen!)).toMatchObject({ ok: false, error: "not_found" });
  });

  it("AMBIGUITY: search_user_items returns id + source per match so two same-named tasks can be told apart", async () => {
    let toolResultSeen: {
      ok: boolean;
      data: { results: Array<{ id: string; source_id?: string; source?: string; source_key?: string }> };
    } | null = null;
    h = await makeHarness({
      AI: {
        run: async (_m: string, input: { messages: Array<{ role: string; content: string }> }) => {
          const toolMsg = input.messages.find((m) => m.role === "tool");
          if (toolMsg) {
            toolResultSeen = JSON.parse(toolMsg.content);
            return finalResponse("Achei duas tarefas 'Academia' — qual delas: em Tarefas ou em Casa?");
          }
          return toolCallResponse("c1", "search_user_items", { query: "academia" });
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-2',?1,'tasks','Casa','{}',1)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-1','tasks-1',?1,'task','Academia','{}',0,?1)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-2','tasks-2',?1,'task','Academia','{}',0,?1)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague a tarefa academia",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    const results = toolResultSeen!.data.results;
    expect(results).toHaveLength(2);
    const sources = results.map((r) => r.source).sort();
    expect(sources).toEqual(["Casa", "Tarefas"]);
    // granularidade "identity" (tasks): source_key sai pronto, sem round extra pra concluir.
    for (const r of results) expect(r.source_key).toMatch(/^tasks-\d\|item-\d\|item-\d$/);
  });

  it("creates several semantic Rhythm entries atomically, without inventing clock times or tasks", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock(
          "c1",
          "add_rhythm_items",
          {
            source_id: "rhythm-1",
            items: [
              { title: "Praticar violão", moment: "manha" },
              { title: "Praticar violão", moment: "noite" },
            ],
          },
          "Adicionei a prática de manhã e à noite, todos os dias.",
        ),
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm-1',?1,'rhythm','Ritmo','{}',0)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "adicione no meu ritmo praticar violão todos os dias de manhã e de noite",
      request_id: crypto.randomUUID(),
    });

    expect(result.status).toBe(200);
    const rows = await h.db
      .prepare("SELECT kind,title,payload_json FROM source_items WHERE source_id='rhythm-1' ORDER BY position")
      .all<{ kind: string; title: string; payload_json: string }>();
    expect(result.json.receipt).toMatchObject({
      outcome: "complete",
      requested: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
    });
    // Verbatim preserva a grafia do usuário, inclusive caixa; períodos são normalizados.
    expect(
      rows.results.map((row) => ({ kind: row.kind, title: row.title, payload: JSON.parse(row.payload_json) })),
    ).toEqual([
      { kind: "item", title: "praticar violão", payload: { moment: "manha" } },
      { kind: "item", title: "praticar violão", payload: { moment: "noite" } },
    ]);
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM agenda_events").first<{ n: number }>()).toEqual({ n: 0 });
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='rhythm-1' AND kind='task'")
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });

  it("keeps a Rhythm batch idempotent when the same request is retried", async () => {
    let round = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          round += 1;
          return round % 2 === 1
            ? toolCallResponse("c1", "add_rhythm_items", {
                source_id: "rhythm-1",
                items: [
                  { title: "Alongar", moment: "manha" },
                  { title: "Alongar", moment: "noite" },
                ],
              })
            : finalResponse("Pronto.");
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm-1',?1,'rhythm','Ritmo','{}',0)",
      )
      .bind(user.id)
      .run();
    const requestId = crypto.randomUUID();
    const body = { message: "adicione alongar todo dia de manhã e de noite", request_id: requestId };

    expect((await h.request(user.token, "POST", "/api/assistant/chat", body)).status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/assistant/chat", body)).status).toBe(200);
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='rhythm-1'").first<{ n: number }>(),
    ).toEqual({ n: 2 });
  });

  it("updates one Rhythm entry semantically and preserves the sibling period", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock(
          "c1",
          "update_rhythm_item",
          {
            source_id: "rhythm-1",
            item_id: "morning",
            moment: "tarde",
          },
          "Passei a prática da manhã para a tarde.",
        ),
      },
    });
    const user = await paidUser();
    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm-1',?1,'rhythm','Ritmo','{}',0)",
        )
        .bind(user.id),
      h.db
        .prepare(
          "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('morning','rhythm-1',?1,'item','Praticar violão','{\"moment\":\"manha\"}',0,?1)",
        )
        .bind(user.id),
      h.db
        .prepare(
          "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('night','rhythm-1',?1,'item','Praticar violão','{\"moment\":\"noite\"}',1,?1)",
        )
        .bind(user.id),
    ]);

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "mude a prática da manhã para a tarde",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    const rows = await h.db
      .prepare("SELECT id,title,payload_json FROM source_items WHERE source_id='rhythm-1' ORDER BY position")
      .all<{ id: string; title: string; payload_json: string }>();
    expect(
      rows.results.map((row) => ({ id: row.id, title: row.title, payload: JSON.parse(row.payload_json) })),
    ).toEqual([
      { id: "morning", title: "Praticar violão", payload: { moment: "tarde" } },
      { id: "night", title: "Praticar violão", payload: { moment: "noite" } },
    ]);
  });

  it("deletes a Rhythm entry when the person asks to remove one period", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock(
          "c1",
          "delete_item",
          {
            source_id: "rhythm-1",
            item_id: "afternoon",
          },
          "Removi o Shipclub da tarde.",
        ),
      },
    });
    const user = await paidUser();
    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm-1',?1,'rhythm','Ritmo semanal','{}',0)",
        )
        .bind(user.id),
      h.db
        .prepare(
          "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('afternoon','rhythm-1',?1,'item','Shipclub','{\"moment\":\"tarde\"}',0,?1)",
        )
        .bind(user.id),
    ]);

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague o Shipclub da tarde do meu Ritmo",
      request_id: crypto.randomUUID(),
    });

    expect(result.status).toBe(200);
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='rhythm-1'").first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });

  it("enforces account scope for semantic Rhythm writes", async () => {
    h = await makeHarness({
      AI: {
        run: singleToolMock(
          "c1",
          "add_rhythm_items",
          { source_id: "victim-rhythm", items: [{ title: "Invadir", moment: "manha" }] },
          "Pronto.",
        ),
      },
    });
    const attacker = await paidUser();
    const victim = await h.createUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('victim-rhythm',?1,'rhythm','Ritmo','{}',0)",
      )
      .bind(victim.id)
      .run();

    expect(
      (
        await h.request(attacker.token, "POST", "/api/assistant/chat", {
          message: "adicione isso ao ritmo",
          request_id: crypto.randomUUID(),
        })
      ).status,
    ).toBe(200);
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='victim-rhythm'")
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });

  it("stops after the same failed tool call is repeated", async () => {
    let calls = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          calls += 1;
          return toolCallResponse(`c${calls}`, "delete_item", { source_id: "tasks-1", item_id: "missing" });
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague a tarefa inexistente",
      request_id: crypto.randomUUID(),
    });
    expect(result).toMatchObject({ status: 503, json: { error: "assistant_unavailable" } });
    expect(calls).toBe(2);
  });

  it("allows a corrected tool call after a failure and requires the real mutation receipt", async () => {
    let round = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          round += 1;
          if (round === 1) return toolCallResponse("bad", "delete_item", { source_id: "tasks-1", item_id: "missing" });
          if (round === 2) return toolCallResponse("good", "delete_item", { source_id: "tasks-1", item_id: "real" });
          return finalResponse("Apaguei a tarefa.");
        },
      },
    });
    const user = await paidUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('real','tasks-1',?1,'task','Real','{}',0,?1)",
      )
      .bind(user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "apague a tarefa real",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(await h.db.prepare("SELECT id FROM source_items WHERE id='real'").first()).toBeNull();
  });
});

// tests/assistantAllowlist.test.ts — O TOOLSET OFERECIDO É A ALLOWLIST DE EXECUÇÃO.
//
// Até esta rodada, `executeTool` conferia três coisas — a capability existe no registry global, a
// escrita está autorizada, o schema bate — e NENHUMA delas pergunta se aquela capability estava na
// mesa naquele turno. O toolset era higiene de prompt: reduzia o que o modelo VIA, não o que ele
// PODIA. Um modelo que emitisse `create_event` num turno de Grade executava o evento, porque
// `create_event` existe no catálogo e a pessoa autorizou "uma" escrita.
//
// O caminho XML (worker/lib/assistantProvider.ts) torna isso pior de propósito: ele extrai nomes de
// tool do CONTEÚDO do modelo, então qualquer texto capaz de virar `<tool_call>` chegava ao executor.
//
// Invariant desta suíte: tool chamada ∈ allowlist imutável da rodada. Fora dela = `tool_not_allowed`
// e ZERO efeito — provado no banco, nunca na resposta em texto.

import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

type Rodada = { tools: string[] };

/** Um turno de escrita cujo conceito é `timetable`: o toolset da rodada não contém NENHUMA
 *  capability de agenda. O modelo, ainda assim, tenta criar um evento — nativamente ou por XML. */
async function turnoDeGrade(emitir: "nativo" | "xml") {
  const rodadas: Rodada[] = [];
  const resultadosDeTool: string[] = [];
  let round = 0;
  h = await makeHarness({
    ASSISTANT_PREFLIGHT: "1",
    AI: {
      run: async (
        _model: string,
        input: {
          response_format?: unknown;
          tools?: Array<{ function: { name: string } }>;
          messages?: Array<{ role: string; content: string }>;
        },
      ) => {
        if (input.response_format) {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: "write",
                    concept: "timetable",
                    explicit_write: true,
                    operation_hints: [],
                    scope: "focused",
                    enrichment_useful: false,
                  }),
                },
              },
            ],
          };
        }
        rodadas.push({ tools: (input.tools ?? []).map((tool) => tool.function.name) });
        for (const message of input.messages ?? []) {
          if (message.role === "tool") resultadosDeTool.push(message.content);
        }
        round += 1;
        if (round === 1) {
          const args = { source_id: "cal-1", title: "GEO", date: "2026-09-07", start_time: "19:00", end_time: "20:40" };
          return emitir === "nativo"
            ? {
                choices: [
                  {
                    message: {
                      content: null,
                      tool_calls: [{ id: "c1", function: { name: "create_event", arguments: JSON.stringify(args) } }],
                    },
                  },
                ],
              }
            : {
                choices: [
                  {
                    message: {
                      content: `<tool_call>create_event\n<arg_key>source_id</arg_key><arg_value>cal-1</arg_value>\n<arg_key>title</arg_key><arg_value>GEO</arg_value>\n<arg_key>date</arg_key><arg_value>2026-09-07</arg_value>\n</tool_call>`,
                    },
                  },
                ],
              };
        }
        return { choices: [{ message: { content: "Não consigo cadastrar isso por aqui.", tool_calls: [] } }] };
      },
    },
  });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  // O calendário EXISTE e create_event é perfeitamente executável nesta conta: é isso que torna a
  // prova honesta — o que barra a chamada é a allowlist da rodada, não a falta de destino.
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('cal-1',?1,'calendar','Agenda','{}',0)",
    )
    .bind(user.id)
    .run();

  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "cadastre minha grade: SEG GEO 19:00-20:40",
    request_id: crypto.randomUUID(),
  });
  const eventos = await h.db
    .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id=?1")
    .bind(user.id)
    .first<{ n: number }>();
  return { rodadas, response, eventos: eventos!.n, resultadosDeTool };
}

describe("allowlist de execução por rodada", () => {
  it("recusa uma tool nativa fora do toolset da rodada, sem nenhum efeito no banco", async () => {
    const { rodadas, response, eventos, resultadosDeTool } = await turnoDeGrade("nativo");

    expect(response.status).toBe(200);
    // A premissa do teste: create_event nunca foi oferecida neste turno.
    for (const [i, rodada] of rodadas.entries()) expect(rodada.tools, `rodada ${i + 1}`).not.toContain("create_event");
    expect(eventos).toBe(0);
    expect(resultadosDeTool.join("\n")).toContain("tool_not_allowed");
  });

  it("recusa também a tool extraída do conteúdo pelo fallback XML", async () => {
    const { response, eventos, resultadosDeTool } = await turnoDeGrade("xml");

    expect(response.status).toBe(200);
    expect(eventos).toBe(0);
    expect(resultadosDeTool.join("\n")).toContain("tool_not_allowed");
  });

  it("recuperação de conceito desconhecido não abre a superfície inteira de mutação", async () => {
    let round = 0;
    const offered: string[][] = [];
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (
          _model: string,
          input: { response_format?: unknown; tools?: Array<{ function: { name: string } }> },
        ) => {
          if (input.response_format)
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      mode: "write",
                      concept: "other",
                      explicit_write: true,
                      operation_hints: ["create_event"],
                      scope: "broad",
                      enrichment_useful: false,
                      write_request_quote: "cadastre dentista",
                      subject: "self",
                      intents: [{ concept: "other", write: true }],
                    }),
                  },
                },
              ],
            };
          offered.push((input.tools ?? []).map((tool) => tool.function.name));
          round += 1;
          if (round === 1) return { choices: [{ message: { content: "Vou tentar.", tool_calls: [] } }] };
          if (round === 2)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "c1",
                        function: {
                          name: "create_event",
                          arguments: JSON.stringify({ source_id: "cal-1", title: "Dentista", date: "2026-09-09" }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          return { choices: [{ message: { content: "Não gravei.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(`ent-${user.id}`, user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('cal-1',?1,'calendar','Agenda','{}',0)",
      )
      .bind(user.id)
      .run();

    const response = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "cadastre dentista na quarta",
      request_id: crypto.randomUUID(),
    });
    expect(response.status).toBe(200);
    for (const tools of offered) expect(tools).not.toContain("create_event");
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id=?1")
        .bind(user.id)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });
});

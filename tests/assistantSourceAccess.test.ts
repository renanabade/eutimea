// tests/assistantSourceAccess.test.ts — O ASSISTENTE PRECISA ENXERGAR O QUE A TELA ENXERGA.
//
// O mapa de fontes e o resolvedor de fonte perguntavam `WHERE user_id = ?`: só fontes PRÓPRIAS. Mas
// a Biblioteca mostra também as compartilhadas — a lista de compras que o casal divide, a rotina de
// casa dos irmãos — e a pessoa fala delas com o Assistente exatamente como fala das suas.
//
// A consequência não era só "não encontrei": era o Assistente oferecer criar uma SEGUNDA fonte com
// o mesmo nome de uma que já está na tela.

import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

/** Duas contas: a de quem conversa e a de quem compartilhou uma fonte com ela. */
async function contasComFonteCompartilhada() {
  const leitor = await h!.createUser();
  const dono = await h!.createUser();
  await h!.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${leitor.id}`, leitor.id)
    .run();
  await h!.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('propria',?1,'tasks','Minhas tarefas','{}',0)",
    )
    .bind(leitor.id)
    .run();
  await h!.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('compartilhada',?1,'tasks','Casa','{}',0)",
    )
    .bind(dono.id)
    .run();
  await h!.db
    .prepare("INSERT INTO source_members (source_id,user_id,role) VALUES ('compartilhada',?1,'editor')")
    .bind(leitor.id)
    .run();
  return { leitor, dono };
}

describe("paridade de acesso a fontes", () => {
  it("entrega seções e responsáveis de Tarefas no mapa e preserva todos os campos ao criar e editar", async () => {
    let round = 0;
    let mapa: unknown;
    let assigneeId = "";
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
          const preload = (input.messages ?? []).find(
            (entry) => entry.role === "system" && entry.content.startsWith("Fontes desta conta"),
          );
          if (preload) mapa = JSON.parse(preload.content.slice(preload.content.indexOf("{")));
          round++;
          if (round === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "c1",
                        function: {
                          name: "create_task",
                          arguments: JSON.stringify({
                            source_id: "compartilhada",
                            title: "Pagar internet",
                            date: "2026-09-12",
                            note: "Usar o cartão azul",
                            section_id: "Contas",
                            tone: "foco",
                            assignee_id: assigneeId,
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          if (round === 2) {
            const item = await h!.db
              .prepare("SELECT id FROM source_items WHERE source_id='compartilhada'")
              .first<{ id: string }>();
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "c2",
                        function: {
                          name: "update_item",
                          arguments: JSON.stringify({
                            source_id: "compartilhada",
                            item_id: item!.id,
                            note: "Pago pelo aplicativo",
                            section_id: null,
                            assignee_id: null,
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          }
          return { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] };
        },
      },
    });
    const { leitor, dono } = await contasComFonteCompartilhada();
    assigneeId = leitor.id;
    await h.db
      .prepare("UPDATE sources SET config_json=?1 WHERE id='compartilhada'")
      .bind(JSON.stringify({ sections: ["Contas"] }))
      .run();

    const response = await h.request(leitor.token, "POST", "/api/assistant/chat", {
      message:
        "crie Pagar internet em Contas, para mim, dia 12/09/2026, com nota Usar o cartão azul; depois tire da seção e troque a nota para Pago pelo aplicativo",
      request_id: crypto.randomUUID(),
    });
    expect(response.status).toBe(200);
    const source = (
      mapa as { sources: Array<{ id: string; task_structure?: { sections: unknown[]; members: unknown[] } }> }
    ).sources.find((entry) => entry.id === "compartilhada");
    expect(source?.task_structure).toEqual({
      sections: [{ id: "Contas", label: "Contas" }],
      members: expect.arrayContaining([
        expect.objectContaining({ user_id: leitor.id, role: "editor" }),
        expect.objectContaining({ user_id: dono.id, role: "owner" }),
      ]),
    });
    const row = await h.db
      .prepare("SELECT id,user_id,payload_json FROM source_items WHERE source_id='compartilhada'")
      .first<{ id: string; user_id: string; payload_json: string }>();
    expect(row?.user_id).toBe(dono.id);
    expect(JSON.parse(row!.payload_json)).toMatchObject({ date: "2026-09-12", tone: "foco" });
    const item = await h.request(leitor.token, "GET", "/api/sources");
    const saved = (
      item.json as {
        sources: Array<{ id: string; items: Array<{ payload: Record<string, unknown>; assignee_id: string | null }> }>;
      }
    ).sources.find((entry) => entry.id === "compartilhada")!.items[0]!;
    expect(saved.payload).toEqual({
      date: "2026-09-12",
      note: "Pago pelo aplicativo",
      section: "",
      state: "active",
      tone: "foco",
    });
    expect(saved.assignee_id).toBeNull();
  });

  it("o mapa da rotina traz a fonte compartilhada, marcada como tal", async () => {
    let mapa: unknown;
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
          const preload = (input.messages ?? []).find(
            (entry) => entry.role === "system" && entry.content.startsWith("Fontes desta conta"),
          );
          if (preload) mapa = JSON.parse(preload.content.slice(preload.content.indexOf("{")));
          return { choices: [{ message: { content: "Sua semana está tranquila.", tool_calls: [] } }] };
        },
      },
    });
    const { leitor } = await contasComFonteCompartilhada();

    const result = await h.request(leitor.token, "POST", "/api/assistant/chat", {
      message: "o que tem na Casa?",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);

    const sources = (mapa as { sources: Array<{ id: string; title: string; shared: boolean; can_write: boolean }> })
      .sources;
    expect(sources.map((entry) => entry.id).sort()).toEqual(["compartilhada", "propria"]);
    expect(sources.find((entry) => entry.id === "compartilhada")).toMatchObject({
      title: "Casa",
      shared: true,
      can_write: true,
    });
    expect(sources.find((entry) => entry.id === "propria")).toMatchObject({ shared: false });
    // TRUNCAMENTO DECLARADO: "não achei" nunca pode ser lido como "não existe".
    expect((mapa as { complete: boolean }).complete).toBe(true);
  });

  it("escreve na fonte compartilhada gravando o item na casa do DONO", async () => {
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages?: Array<{ role: string }> }) => {
          const jaChamou = (input.messages ?? []).some((entry) => entry.role === "tool");
          return jaChamou
            ? { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] }
            : {
                choices: [
                  {
                    message: {
                      content: null,
                      tool_calls: [
                        {
                          id: "c1",
                          function: {
                            name: "create_task",
                            arguments: JSON.stringify({ source_id: "compartilhada", title: "Comprar detergente" }),
                          },
                        },
                      ],
                    },
                  },
                ],
              };
        },
      },
    });
    const { leitor, dono } = await contasComFonteCompartilhada();

    const result = await h.request(leitor.token, "POST", "/api/assistant/chat", {
      message: "adiciona comprar detergente na Casa",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);

    const row = await h.db
      .prepare("SELECT user_id, created_by FROM source_items WHERE source_id='compartilhada'")
      .first<{ user_id: string; created_by: string }>();
    // A fonte é a casa: o item é do DONO, e quem criou fica registrado como o convidado.
    expect(row?.user_id).toBe(dono.id);
    expect(row?.created_by).toBe(leitor.id);
  });

  it("busca depois o item da fonte compartilhada que a própria tela mostra", async () => {
    let toolResult = "";
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
          const result = (input.messages ?? []).findLast((entry) => entry.role === "tool");
          if (result) {
            toolResult = result.content;
            return { choices: [{ message: { content: "Encontrei.", tool_calls: [] } }] };
          }
          return {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "c1",
                      function: {
                        name: "search_user_items",
                        arguments: JSON.stringify({ query: "detergente" }),
                      },
                    },
                  ],
                },
              },
            ],
          };
        },
      },
    });
    const { leitor, dono } = await contasComFonteCompartilhada();
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item-1','compartilhada',?1,'task','Comprar detergente','{}',0,?1)",
      )
      .bind(dono.id)
      .run();

    const result = await h.request(leitor.token, "POST", "/api/assistant/chat", {
      message: "procure detergente na Casa",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(toolResult).toContain("Comprar detergente");
    expect(toolResult).toContain("compartilhada");
  });

  it("continua sem alcançar a fonte de quem não compartilhou nada", async () => {
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages?: Array<{ role: string }> }) => {
          const jaChamou = (input.messages ?? []).some((entry) => entry.role === "tool");
          return jaChamou
            ? { choices: [{ message: { content: "Não encontrei.", tool_calls: [] } }] }
            : {
                choices: [
                  {
                    message: {
                      content: null,
                      tool_calls: [
                        {
                          id: "c1",
                          function: {
                            name: "create_task",
                            arguments: JSON.stringify({ source_id: "alheia", title: "Invadir" }),
                          },
                        },
                      ],
                    },
                  },
                ],
              };
        },
      },
    });
    const intruso = await h.createUser();
    const estranho = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(`ent-${intruso.id}`, intruso.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('alheia',?1,'tasks','Privada','{}',0)",
      )
      .bind(estranho.id)
      .run();

    const result = await h.request(intruso.token, "POST", "/api/assistant/chat", {
      message: "adiciona invadir na Privada",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='alheia'").first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });
});

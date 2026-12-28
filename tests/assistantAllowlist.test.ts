// tests/assistantAllowlist.test.ts: THE OFFERED TOOLSET IS THE EXECUTION ALLOWLIST.
//
// Until this round, `executeTool` checked three things (the capability exists in the global registry, the write is
// authorized, the schema matches) and NONE of them asks whether that capability was on the table in that turn. The
// toolset was prompt hygiene: it reduced what the model SAW, not what it COULD do. A model that emitted
// `create_event` in a Timetable turn executed the event, because `create_event` exists in the catalog and the
// person authorized "a" write.
//
// The XML path (worker/lib/assistantProvider.ts) makes this worse on purpose: it extracts tool names from the
// model's CONTENT, so any text able to become `<tool_call>` reached the executor.
//
// Invariant of this suite: called tool ∈ immutable allowlist of the round. Outside it = `tool_not_allowed` and ZERO
// effect, proven in the database, never in the text response.

import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

type Rodada = { tools: string[] };

/**
 * A write turn whose concept is `timetable`: the round's toolset contains NO calendar capability. The model
 * nevertheless tries to create an event, natively or through XML.
 */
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
  // The calendar EXISTS and create_event is perfectly executable on this account: that is what makes the proof
  // honest. What blocks the call is the round's allowlist, not the lack of a destination.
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

describe("per-round execution allowlist", () => {
  it("refuses a native tool outside the round's toolset, with no effect on the database", async () => {
    const { rodadas, response, eventos, resultadosDeTool } = await turnoDeGrade("nativo");

    expect(response.status).toBe(200);
    // The test's premise: create_event was never offered in this turn.
    for (const [i, rodada] of rodadas.entries()) expect(rodada.tools, `rodada ${i + 1}`).not.toContain("create_event");
    expect(eventos).toBe(0);
    expect(resultadosDeTool.join("\n")).toContain("tool_not_allowed");
  });

  it("also refuses the tool extracted from content by the XML fallback", async () => {
    const { response, eventos, resultadosDeTool } = await turnoDeGrade("xml");

    expect(response.status).toBe(200);
    expect(eventos).toBe(0);
    expect(resultadosDeTool.join("\n")).toContain("tool_not_allowed");
  });

  it("recovery from an unknown concept does not open the whole mutation surface", async () => {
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

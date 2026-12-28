// tests/assistantTelemetry.test.ts: internal telemetry (worker/routes/assistant.ts) must report what happened
// (model, rounds, time, error reason) while NEVER carrying what the person wrote or what the routine holds
// (CONTRACTS §8), and the WRITE tool loop must stay bounded even when the model never decides to stop on its own.

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { ASSISTANT_ADVANCED_MODEL, ASSISTANT_DEFAULT_MODEL } from "../worker/lib/assistant";

// Discarded AND forgotten: a repeated `dispose()` on an already closed harness blows up ("Server is not running")
// and takes down the next test for a reason unrelated to what it asserts.
let h: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

/**
 * Closed list: a new telemetry field must be added HERE on purpose. That is what keeps the person's content from
 * entering the log by carelessness: no free field passes.
 */
const TELEMETRY_FIELDS = new Set([
  "requestId",
  "model",
  "routeKind",
  "readIntent",
  "readHorizon",
  "round",
  "toolCalls",
  "toolsUsed",
  "snapshotMs",
  "finishReason",
  "usage",
  "errorCode",
  "errorName",
  "totalMs",
  "preflightMs",
  "preflightModel",
  "preflightMode",
  "preflightDomain",
  "preflightScope",
  "routineMapMs",
  "preflightTaskKind",
  "preflightComplexity",
  "preflightMissingFields",
  "routeReason",
  "hotPathFellBack",
  "toolsetSize",
  "toolsetWidened",
  "enrichmentOffered",
  "modelCalls",
  "modelMsTotal",
  "toolMsTotal",
  "fallbackModelUsed",
  "blockedToolCalls",
  "writeAuthorization",
  "receiptOutcome",
  "effectsRequested",
  "effectsSucceeded",
  "effectsFailed",
  "firstFeedbackMs",
  "firstContentMs",
]);

// CONTRACT · the tool loop response arrives IN PIECES, and only once.
//
// The fast read path always streamed; the tool loop did not: it gathered the whole response and sent a single
// `delta` at the end, after the person had watched the ring spin for tens of seconds. The AssistantPanel comment
// promised the opposite ("the text arrives in pieces... the person does not stare at a stopped indicator") and the
// promise was false on the Worker side.
//
// The two halves of the contract:
//   1. round AFTER the tool read, turn without mutation → streams, and does not repeat at the end.
//   2. turn with a mutation to run → does NOT stream before the receipt, because the receipt may replace "done!"
//      with "3 of 4", and nobody should read "done!" being born letter by letter.
describe("the tool loop response arrives in pieces", () => {
  /** Real Workers AI wire (measured on both GLMs and Gemma): OpenAI-compatible SSE, `data:` + double LF. */
  const sse = (chunks: unknown[]): ReadableStream<Uint8Array> => {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
  };
  const contentChunk = (text: string) => ({ choices: [{ delta: { content: text } }] });
  const deltasOf = (body: string) =>
    [...body.matchAll(/event: delta\ndata: (.+)\n\n/g)].map(
      (match) => (JSON.parse(match[1]!) as { text: string }).text,
    );

  it("streams the text as the model generates it and does not repeat it at the end", async () => {
    let call = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          call += 1;
          if (call === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "t1", function: { name: "get_week_overview", arguments: "{}" } }],
                  },
                },
              ],
            };
          return sse([
            { choices: [{ delta: { reasoning_content: "pensando alto, nunca vai pra tela" } }] },
            contentChunk("Sua quarta de manhã é o único dia útil sem aula "),
            contentChunk("nem compromisso na agenda. "),
            contentChunk("O sábado à tarde também está livre."),
            { choices: [{ finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 8 } },
          ]);
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-stream-loop", user.id)
      .run();

    // Broad analysis: it is what still requires the tool loop after this round. The question about fitting a habit,
    // which opened the investigation, now has its own deterministic shortcut.
    const result = await h.request(user.token, "POST", "/api/assistant/chat/stream", {
      message: "analisa minha semana inteira: conflitos, sobrecarga, o que tá pesando demais",
      request_id: crypto.randomUUID(),
    });

    const body = String(result.json);
    const deltas = deltasOf(body);
    // More than one piece, and their sum is exactly the response: it arrived in parts, whole.
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe(
      "Sua quarta de manhã é o único dia útil sem aula nem compromisso na agenda. O sábado à tarde também está livre.",
    );
    // Arrived BEFORE the end of the turn: that is the difference between reading as it is born and waiting for the
    // whole turn.
    expect(body.indexOf("event: delta")).toBeLessThan(body.indexOf("event: result"));
    // The model's reasoning is NEVER the person's text.
    expect(body).not.toContain("pensando alto");
    expect(body).toContain("event: result");
  });

  it("does not stream before the receipt when the turn has a change to execute", async () => {
    let call = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          call += 1;
          if (call === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "t1", function: { name: "get_week_overview", arguments: "{}" } }],
                  },
                },
              ],
            };
          return sse([contentChunk("Pronto, "), contentChunk("criei tudo.")]);
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-stream-write", user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat/stream", {
      message: "cria uma tarefa pra pagar a internet amanhã",
      request_id: crypto.randomUUID(),
    });

    // No loose pieces: either there was no delta, or there was ONE with the whole, already audited sentence.
    for (const text of deltasOf(String(result.json))) expect(text).not.toBe("Pronto, ");
  });

  // With the response ready one could check and refuse. When streaming, what already went out does not come back,
  // so the gatekeeper holds the start of the text until it can judge. The real form of the leak is a protocol block
  // taking up the whole response, and that is what it catches.
  it("does not let a protocol block leak as text, even when streaming", async () => {
    let call = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          call += 1;
          if (call === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "t1", function: { name: "get_week_overview", arguments: "{}" } }],
                  },
                },
              ],
            };
          return sse([
            contentChunk('```json\n{"tool_calls":'),
            contentChunk('[{"name":"create_task","arguments":{}}]}\n```'),
          ]);
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-stream-leak", user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat/stream", {
      message: "analisa minha semana inteira: conflitos, sobrecarga, o que tá pesando demais",
      request_id: crypto.randomUUID(),
    });

    const body = String(result.json);
    expect(body).not.toContain("event: delta");
    expect(body).not.toContain("tool_calls");
    expect(body).toContain('event: error\ndata: {"error":"assistant_unavailable"}');
  });

  // Some models write the tool call as markup inside the content. The non-streamed path already translated it
  // (assistantProvider); streaming without translating would expose the markup as the response.
  it("executes a tool call in XML arriving through the stream, instead of showing it", async () => {
    let call = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          call += 1;
          if (call === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "t1", function: { name: "get_week_overview", arguments: "{}" } }],
                  },
                },
              ],
            };
          if (call === 2) return sse([contentChunk("<tool_call>get_today"), contentChunk("_overview</tool_call>")]);
          return sse([contentChunk("Sua semana está tranquila.")]);
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-stream-xml", user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat/stream", {
      message: "analisa minha semana inteira: conflitos, sobrecarga, o que tá pesando demais",
      request_id: crypto.randomUUID(),
    });

    const body = String(result.json);
    expect(body).not.toContain("tool_call>");
    expect(body).toContain("Sua semana está tranquila.");
    // The XML tool was actually executed: the turn counts both calls, not just the structured one.
    expect(body).toMatch(/"tool_calls":2/);
  });
});

describe("assistant telemetry and tool-loop limits", () => {
  it("logs only shape/timing for a turn, never the person's message or routine data", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    h = await makeHarness({
      AI: { run: async () => ({ choices: [{ message: { content: "Sua semana está tranquila.", tool_calls: [] } }] }) },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-telemetry", user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks',?1,'tasks','Segredo-Pessoal-XYZ789','{}',0)",
      )
      .bind(user.id)
      .run();

    const secretMessage = "Como está minha semana? Segredo-Pessoal-XYZ789";
    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: secretMessage,
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);

    const telemetryCalls = logSpy.mock.calls.filter((call) => call[0] === "assistant_telemetry");
    expect(telemetryCalls.length).toBeGreaterThan(0);
    for (const call of telemetryCalls) {
      const line = JSON.stringify(call);
      expect(line).not.toContain("Segredo-Pessoal-XYZ789");
      expect(line).not.toContain(secretMessage);
    }
    // only shape and numbers from the known enum, no free field.
    const telemetry = JSON.parse(telemetryCalls[0]![1] as string) as Record<string, unknown>;
    expect(Object.keys(telemetry).length).toBeGreaterThan(0);
    for (const key of Object.keys(telemetry)) expect(TELEMETRY_FIELDS.has(key), key).toBe(true);
  });

  // ── CONTRACT · telemetry must point out WHO spent the time ──
  // Without this, a 12s turn in production is just a number: one cannot tell whether the fault was preflight, the
  // model in the loop, the database or too many rounds. The old `aiCallMs` field was ambiguous between "one call"
  // and "all", and existed only in the fast path.
  it("breaks down turn time into preflight, model and tools, and counts inferences", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let call = 0;
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (_model: string, input: { response_format?: unknown }) => {
          call += 1;
          if (input.response_format)
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      mode: "write",
                      concept: "tasks",
                      explicit_write: true,
                      operation_hints: ["create_task"],
                      scope: "focused",
                      enrichment_useful: false,
                      task_kind: "mutate",
                      complexity: "local",
                      missing_fields: [],
                    }),
                  },
                },
              ],
            };
          if (call === 2)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "t1",
                        function: {
                          name: "create_task",
                          arguments: JSON.stringify({ source_id: "tasks-1", title: "pagar a internet" }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          return { choices: [{ message: { content: "Pronto, criei a tarefa.", tool_calls: [] } }] };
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
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();

    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "cria uma tarefa pra pagar a internet",
      request_id: crypto.randomUUID(),
    });

    const line = logSpy.mock.calls.filter((entry) => entry[0] === "assistant_telemetry").at(-1)!;
    const telemetry = JSON.parse(line[1] as string) as Record<string, number>;
    // Preflight is an inference the person pays for: it counts too, or the total accuses nobody.
    expect(telemetry.modelCalls).toBe(3);
    expect(telemetry.preflightMs).toBeGreaterThanOrEqual(0);
    expect(telemetry.modelMsTotal).toBeGreaterThanOrEqual(telemetry.preflightMs);
    expect(telemetry.toolMsTotal).toBeGreaterThanOrEqual(0);
    // Preflight runs in Promise.all with the map read. Timing the PAIR and calling it "preflight" would attribute
    // D1 time to the model when the database was the slow branch. The two branches are reported separately; the
    // critical path is max(preflightMs, routineMapMs).
    // (Honest limit of this assertion: it proves the SEPARATION, since going back to a single timer makes the field
    // disappear and the test fail, not the accuracy under a slow D1, which would require instrumenting the
    // database.)
    expect(telemetry.routineMapMs).toBeGreaterThanOrEqual(0);
    expect(Object.keys(telemetry)).toContain("routineMapMs");
    expect(telemetry.toolsetSize).toBeGreaterThan(0);
    expect(telemetry.round).toBe(2);
    // And the write path still carries no free field at all.
    for (const key of Object.keys(telemetry)) expect(TELEMETRY_FIELDS.has(key), key).toBe(true);
  });

  it("never sends the AI.run call error message straight to a log when the model fails, but records a typed code", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    h = await makeHarness({
      AI: {
        run: async () => {
          throw new Error("upstream capacity exceeded for account acct_9f2c and key sk_live_super_secret");
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-telemetry-err", user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Resume meu dia",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(503);
    expect(result.json).toEqual({ error: "assistant_unavailable" });

    const telemetry = JSON.parse(logSpy.mock.calls.find((call) => call[0] === "assistant_telemetry")![1] as string);
    expect(telemetry.errorCode).toBe("MODEL_UPSTREAM_ERROR");
    expect(telemetry.errorName).toBe("AssistantRuntimeError");
    expect(JSON.stringify(telemetry)).not.toContain("sk_live_super_secret");
  });

  it("caps the tool loop and fails closed without a forced untooled inference", async () => {
    let calls = 0;
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { tool_choice?: string }) => {
          calls += 1;
          if (input.tool_choice === "none") throw new Error("must not bypass the tool protocol after the cap");
          return {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: `call-${calls}`,
                      function: { name: "search_user_items", arguments: JSON.stringify({ query: "x" }) },
                    },
                  ],
                },
              },
            ],
          };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-limit", user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Busque tudo sobre minhas tarefas, ritmo e leituras cruzando tudo",
      request_id: crypto.randomUUID(),
    });

    expect(result.status).toBe(503);
    expect(result.json).toEqual({ error: "assistant_unavailable" });
    // one inference per round up to MAX_TOOL_ROUNDS (worker/lib/assistant.ts)
    expect(calls).toBe(8);
  });

  it("passes the request's real AbortSignal into every env.AI.run call, so Parar cancels the inference itself", async () => {
    const seenSignals: unknown[] = [];
    h = await makeHarness({
      AI: {
        run: async (_model: string, _input: unknown, options?: { signal?: AbortSignal }) => {
          seenSignals.push(options?.signal);
          return { choices: [{ message: { content: "ok", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-signal", user.id)
      .run();

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Resume meu dia",
      request_id: crypto.randomUUID(),
    });

    expect(result.status).toBe(200);
    expect(seenSignals.length).toBeGreaterThan(0);
    // Before, the AbortSignal was only checked BETWEEN calls: the inference itself never received the signal, so
    // "Stop" did not cancel the env.AI.run() already in progress (it only stopped listening to the SSE).
    for (const signal of seenSignals) expect(signal).toBeInstanceOf(AbortSignal);
  });

  // The read fast path keeps GLM-4.7-Flash without hidden reasoning; the agentic loop uses the full GLM-5.3-Flash,
  // so it does not get the fast path's disabling tuning.
  it("keeps hidden reasoning off only on the 4.7 read-fast path", async () => {
    const inputs: Array<{
      model: string;
      input: { reasoning_effort?: string; chat_template_kwargs?: { enable_thinking: boolean } };
    }> = [];
    h = await makeHarness({
      AI: {
        run: async (
          model: string,
          input: { reasoning_effort?: string; chat_template_kwargs?: { enable_thinking: boolean } },
        ) => {
          inputs.push({ model, input });
          return { choices: [{ message: { content: "Sua semana está tranquila.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-thinking", user.id)
      .run();

    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Como está minha semana?",
      request_id: crypto.randomUUID(),
    });
    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Resume meu dia",
      request_id: crypto.randomUUID(),
    });

    const rapidos = inputs.filter((entry) => entry.model === ASSISTANT_DEFAULT_MODEL);
    const avancados = inputs.filter(
      (entry) => entry.model === ASSISTANT_ADVANCED_MODEL && !("response_format" in entry.input),
    );
    expect(rapidos.length).toBeGreaterThan(0);
    // Reasoning OFF on everything that is not the advanced model. `reasoning_effort` is GLM dialect and goes only
    // to it; what applies to all is `enable_thinking: false` (Gemma: 4961 ms → 333 ms).
    for (const { input } of rapidos) expect(input.chat_template_kwargs).toEqual({ enable_thinking: false });
    // The advanced model is the ONLY one that thinks, and that is what it costs. Except in the compiler, which is
    // also GLM-5.3 but runs with reasoning off on purpose.
    for (const { input } of avancados) expect(input.chat_template_kwargs).toBeUndefined();
  });

  // Reasoning (forced on in GLM-5.3-Flash) consumes the same output budget; 700 tokens, the old single value, cut
  // the advanced model's response before the text, the SAME MODEL_NO_OUTPUT failure as the default model. Distinct
  // budgets: 1536 (default, no reasoning) and 8192 (advanced, with reasoning). The advanced one went up from 2048
  // because in a BATCH call it repeats each item in the output: a list of 80 books is ~1.4k tokens of arguments
  // alone, and the cut came in the middle of the tool call. `max_completion_tokens` is a CEILING, not a target: a
  // short response stays short. Reverting either brings the failure back.
  it("gives the advanced model a larger output budget than the default so forced reasoning still leaves room for text", async () => {
    const budgets: Array<{ model: string; max: unknown }> = [];
    h = await makeHarness({
      AI: {
        run: async (model: string, input: { max_completion_tokens?: number }) => {
          budgets.push({ model, max: input.max_completion_tokens });
          return { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-budget", user.id)
      .run();

    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Como está minha semana?",
      request_id: crypto.randomUUID(),
    });
    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Analise minha semana inteira, conflitos e sobrecarga",
      request_id: crypto.randomUUID(),
    });

    const advanced = budgets.filter((b) => b.model === ASSISTANT_ADVANCED_MODEL);
    const standard = budgets.filter((b) => b.model === ASSISTANT_DEFAULT_MODEL);
    expect(standard.length).toBeGreaterThan(0);
    expect(advanced.length).toBeGreaterThan(0);
    for (const b of standard) expect(b.max).toBe(1536);
    for (const b of advanced) expect(b.max).toBe(8192);
  });

  // ── REGRESSION CAUGHT IN REVIEW ──
  // The day focused `reading` writes started on the fast model, they inherited the 1536 ceiling, which existed for
  // TEXT RESPONSES. Tool arguments come out of the same pocket, and `create_reading_list` with 80 books is ~1,400
  // tokens of arguments alone: the cut comes in the middle of the tool call and the insert dies as a malformed
  // response. It is the same failure that already cost the insert on the advanced model when its ceiling was 2048.
  it("gives the fast model a higher ceiling when it is writing a tool call, not just text", async () => {
    const budgets: Array<{ model: string; max: unknown; comTools: boolean }> = [];
    let call = 0;
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (
          model: string,
          input: { response_format?: unknown; tools?: unknown[]; max_completion_tokens?: number },
        ) => {
          call += 1;
          if (input.response_format)
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      mode: "write",
                      concept: "reading",
                      explicit_write: true,
                      operation_hints: ["create_reading_list"],
                      scope: "focused",
                      enrichment_useful: false,
                      task_kind: "mutate",
                      complexity: "local",
                      missing_fields: [],
                    }),
                  },
                },
              ],
            };
          budgets.push({
            model,
            max: input.max_completion_tokens,
            comTools: Array.isArray(input.tools) && input.tools.length > 0,
          });
          return { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-budget-tools", user.id)
      .run();

    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "cria uma lista de leitura com estes 80 livros",
      request_id: crypto.randomUUID(),
    });

    const rapidoComTools = budgets.filter((entry) => entry.model === ASSISTANT_DEFAULT_MODEL && entry.comTools);
    expect(rapidoComTools.length).toBeGreaterThan(0);
    for (const entry of rapidoComTools) expect(entry.max).toBe(4096);
  });

  // The advanced model THINKS, and keeps thinking, but with a ceiling. Measured on 2026-09-04 against Workers AI,
  // same final round and same messages, 5 samples per arm: without the knob, p50 31,372 ms and 1,329 output tokens;
  // with `reasoning_effort: "low"`, p50 7,244 ms and 336 tokens. In the 12-case corpus of the end-to-end bench,
  // final state accuracy went from 11/12 to 12/12, and the broad analysis, the question that motivated the round,
  // fell from 57.2 s to 17.0 s.
  //
  // What this test FORBIDS, and this is the half that matters: `chat_template_kwargs` on the advanced model.
  // Disabling GLM-5.3 reasoning does not turn it off: it makes it spill the draft as the response (measured:
  // English text starting with "Let me analyze the user's routine", and one run with a literal `</think>` in the
  // middle of the text). Constraining is the contract; disabling is the bug.
  it("constrains reasoning on the advanced model instead of disabling it", async () => {
    const inputs: Array<{ reasoning_effort?: string; chat_template_kwargs?: unknown }> = [];
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { reasoning_effort?: string; chat_template_kwargs?: unknown }) => {
          inputs.push(input);
          return { choices: [{ message: { content: "Análise pronta.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-advanced-thinking", user.id)
      .run();

    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Analise minha semana inteira, conflitos e sobrecarga",
      request_id: crypto.randomUUID(),
    });

    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.reasoning_effort).toBe("low");
    expect(inputs[0]!.chat_template_kwargs).toBeUndefined();
  });
});

// CONTRACT · the turn does not spend an inference to find out where things are.
//
// The previous design had the model call get_routine_map before deciding the destination source, and that is the
// first thing almost every write request needs to know. It was a whole round of the advanced model, with reasoning
// on, spent on a D1 query of a few milliseconds.

describe("assistant turn cost", () => {
  // ── NEW CONTRACT (replaces "every agentic path goes to the advanced model") ──
  //
  // The old contract said any agentic turn needed 5.3 because it resolves referent, capability and argument.
  // End-to-end measurement (scripts/assistant-e2e-bench.ts, with REALISTIC tool results: a nonexistent id returns
  // not_found, as in the Worker) showed this does not hold for every determined write, but holds for Calendar.
  //
  // EXPENSIVE LESSON, recorded here on purpose: the first version of this benchmark had the date ORACLE wrong.
  // 2026-09-02 is a Wednesday, so "Friday" is 2026-09-04, and the oracle demanded 2026-09-05, which is a Saturday.
  // It failed exactly those who got it right. A claim about a relative date is not checked in one's head: it is
  // computed. While the oracle was wrong, the conclusion about which model was better was INVERTED.
  //
  // The yardstick is now COMPLEXITY, not `mode` or a domain allowlist: local work (write or read, of any structure)
  // belongs to the default agent; the advanced one gets what spans the routine, analysis and semantic uncertainty,
  // and is also the fallback. Deliberately split into two cases: each harness costs ~5s and six of them exceed
  // vitest's 20s ceiling, the same reason the test this one replaces already lived at the limit.
  const modelosDe = async (message: string, intent: Record<string, unknown>) => {
    const modelos: string[] = [];
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (model: string, input: { response_format?: unknown }) => {
          if (input.response_format) return { choices: [{ message: { content: JSON.stringify(intent) } }] };
          modelos.push(model);
          return { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-modelo", user.id)
      .run();
    await h.request(user.token, "POST", "/api/assistant/chat", { message, request_id: crypto.randomUUID() });
    const aberto = h;
    h = undefined;
    await aberto?.dispose();
    return modelos;
  };
  const base = {
    explicit_write: true,
    operation_hints: [],
    enrichment_useful: false,
    task_kind: "mutate",
    complexity: "local",
    missing_fields: [],
    subject: "self",
  };

  // ONE CASE PER `it`, not a loop inside one: each harness boots a D1 and runs the migrations (~5 s), so three
  // cases in one test are one step from vitest's 20 s ceiling, and they kept blowing it when anything on the hot
  // path got a bit more expensive. The loop saved lines and paid with a test failing by clock, not by behavior.

  // LOCAL work, of any structure, and now including Calendar, which the old yardstick excluded by domain. Domain
  // exclusion was a second parallel yardstick; today there is only one.
  for (const concept of ["tasks", "rhythm", "completion", "agenda"] as const) {
    it(`starts a local write of ${concept} on the default model`, async () => {
      const modelos = await modelosDe("Crie uma tarefa amanhã", { ...base, mode: "write", concept, scope: "focused" });
      // The turn STARTS on the fast model. This mock never executes any mutation, so escalation fires right after
      // and the next round is the advanced one's: the correct behavior, and the reason the assertion is about the
      // first inference and not all of them.
      expect(modelos[0]).toBe(ASSISTANT_DEFAULT_MODEL);
    });
  }

  // THE ADVANCED MODEL BECAME THE FALLBACK: it gets what spans the routine, analysis and semantic uncertainty. No
  // default-model inference in those turns.
  for (const [nome, intent] of [
    [
      "análise cross-domain",
      {
        ...base,
        mode: "read",
        concept: "agenda",
        scope: "broad",
        explicit_write: false,
        task_kind: "analyze",
        complexity: "cross_domain",
      },
    ],
    [
      "leitura ampla de agenda",
      { ...base, mode: "read", concept: "agenda", scope: "broad", explicit_write: false, task_kind: "inspect" },
    ],
    [
      "conceito fora do mapa",
      { ...base, mode: "ambiguous", concept: "other", scope: "focused", explicit_write: false, task_kind: "clarify" },
    ],
  ] as const) {
    it(`reserves the advanced model for ${nome}`, async () => {
      const modelos = await modelosDe("Analise minha semana inteira, conflitos e sobrecarga", intent);
      expect(modelos.length).toBeGreaterThan(0);
      expect(modelos.every((model) => model === ASSISTANT_ADVANCED_MODEL)).toBe(true);
    });
  }

  // The deterministic read shortcut stays on the fast model ON PURPOSE: the Worker already resolved the data in the
  // snapshot, so the model only compares and explains.
  it("keeps deterministic reading on the fast model, without going through the loop", async () => {
    const modelos: string[] = [];
    h = await makeHarness({
      AI: {
        run: async (model: string) => {
          modelos.push(model);
          return { choices: [{ message: { content: "Sexta é o melhor dia.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-leitura", user.id)
      .run();
    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Qual o melhor dia para uma aula de inglês na minha rotina?",
      request_id: crypto.randomUUID(),
    });
    expect(modelos).toEqual([ASSISTANT_DEFAULT_MODEL]);
  });

  // ── Escalation exists and is ONE-way ──
  // A write turn that started on the fast model and ended without any successful mutation is inability, not
  // self-correction: the second attempt gets the advanced model, with the context and tool results already obtained
  // preserved, so work done is not repeated.
  it("escalates from fast to advanced when the write does not materialize, preserving context", async () => {
    const modelos: string[] = [];
    let tamanhoDoContextoNaEscalada = 0;
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (model: string, input: { response_format?: unknown; messages?: unknown[] }) => {
          if (input.response_format)
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      mode: "write",
                      concept: "tasks",
                      explicit_write: true,
                      operation_hints: [],
                      scope: "focused",
                      enrichment_useful: false,
                      task_kind: "mutate",
                      complexity: "local",
                      missing_fields: [],
                      subject: "self",
                      write_request_quote: "cria uma tarefa",
                    }),
                  },
                },
              ],
            };
          modelos.push(model);
          // 1st round: the fast model gives up without executing anything → escalates.
          if (modelos.length === 1)
            return { choices: [{ message: { content: "Não consegui fazer isso.", tool_calls: [] } }] };
          // 2nd: the advanced model executes. From the 3rd on it answers with text, otherwise the loop would create
          // a task per round.
          if (modelos.length > 2)
            return { choices: [{ message: { content: "Pronto, criei a tarefa.", tool_calls: [] } }] };
          tamanhoDoContextoNaEscalada = (input.messages ?? []).length;
          return {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "t1",
                      function: {
                        name: "create_task",
                        arguments: JSON.stringify({ source_id: "tasks-1", title: "pagar a internet" }),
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
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-escala", user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();

    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "cria uma tarefa pra pagar a internet",
      request_id: crypto.randomUUID(),
    });

    expect(modelos[0]).toBe(ASSISTANT_DEFAULT_MODEL);
    expect(modelos[1]).toBe(ASSISTANT_ADVANCED_MODEL);
    // The advanced model inherits the whole turn instead of starting from zero.
    expect(tamanhoDoContextoNaEscalada).toBeGreaterThan(3);
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='tasks-1'").first<{ n: number }>(),
    ).toEqual({ n: 1 });
  });

  it("delivers the routine map in the prompt instead of charging a round for it", async () => {
    const prompts: string[] = [];
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
          for (const message of input.messages ?? []) if (message.role === "system") prompts.push(message.content);
          return { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind("ent-mapa", user.id)
      .run();
    const fonte = await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Faculdade" });
    expect(fonte.status).toBe(201);

    await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "Crie uma tarefa de entregar o trabalho amanhã",
      request_id: crypto.randomUUID(),
    });

    // the account's real source reaches the model through the prompt, with id and title, before the first round
    const comMapa = prompts.filter((prompt) => prompt.includes("Faculdade"));
    expect(comMapa.length).toBeGreaterThan(0);
    expect(comMapa[0]).toContain(fonte.json.source.id as string);
    expect(comMapa[0]).toContain("get_routine_map");
  });

  it("does not leak one account's map into another's turn", async () => {
    const prompts: string[] = [];
    h = await makeHarness({
      AI: {
        run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
          for (const message of input.messages ?? []) if (message.role === "system") prompts.push(message.content);
          return { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] };
        },
      },
    });
    const dona = await h.createUser("Dona");
    const outra = await h.createUser("Outra");
    for (const quem of [dona, outra]) {
      await h.db
        .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
        .bind(`ent-${quem.id}`, quem.id)
        .run();
    }
    await h.request(dona.token, "POST", "/api/sources", { type: "tasks", title: "Fonte secreta da dona" });

    await h.request(outra.token, "POST", "/api/assistant/chat", {
      message: "Crie uma tarefa de comprar pão amanhã",
      request_id: crypto.randomUUID(),
    });

    expect(prompts.join("\n")).not.toContain("Fonte secreta da dona");
  });
});

// tests/assistantTelemetry.test.ts — a telemetria interna (worker/routes/assistant.ts) precisa
// contar o que aconteceu (modelo, rodadas, tempo, motivo do erro) sem NUNCA carregar o que a
// pessoa escreveu ou o que a rotina guarda (CONTRACTS §8) — e o loop de tools de ESCRITA precisa
// continuar limitado mesmo quando o modelo nunca decide parar sozinho.

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { ASSISTANT_ADVANCED_MODEL, ASSISTANT_DEFAULT_MODEL } from "../worker/lib/assistant";

// Descartado E esquecido: um `dispose()` repetido num harness já fechado estoura ("Server is not
// running") e derruba o teste seguinte por um motivo que não tem nada a ver com o que ele afirma.
let h: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

/** Lista fechada: um campo novo na telemetria tem que ser adicionado AQUI de propósito. É o que
 *  impede conteúdo da pessoa de entrar no log por descuido — nenhum campo livre passa. */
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

// ─────────────────────────────────────────────────────────────────────────────────────────────
// CONTRATO · a resposta do loop de tools chega EM PEDAÇOS, e uma vez só.
//
// O caminho rápido de leitura sempre transmitiu; o loop de tools, não — ele juntava a resposta
// inteira e mandava um único `delta` no fim, depois de a pessoa ter olhado o anel girar por
// dezenas de segundos. O comentário do AssistantPanel prometia o contrário ("o texto chega em
// pedaços... a pessoa não fica olhando um indicador parado") e a promessa era falsa do lado do
// Worker.
//
// As duas metades do contrato:
//   1. rodada DEPOIS da leitura de tool, turno sem mutação → transmite, e não repete no fim.
//   2. turno com mutação a executar → NÃO transmite antes do recibo, porque o recibo pode
//      substituir "pronto!" por "3 de 4", e ninguém deve ler o "pronto!" nascendo letra a letra.
describe("a resposta do loop de tools chega em pedaços", () => {
  /** Wire real do Workers AI (medido nos dois GLM e no Gemma): SSE OpenAI-compat, `data:` + LF duplo. */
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

  it("transmite o texto conforme o modelo gera e não o repete no fim", async () => {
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

    // Análise ampla: é o que continua exigindo o loop de tools depois desta rodada — a pergunta de
    // encaixar hábito, que abriu a investigação, agora tem atalho determinístico próprio.
    const result = await h.request(user.token, "POST", "/api/assistant/chat/stream", {
      message: "analisa minha semana inteira: conflitos, sobrecarga, o que tá pesando demais",
      request_id: crypto.randomUUID(),
    });

    const body = String(result.json);
    const deltas = deltasOf(body);
    // Mais de um pedaço, e a soma deles é exatamente a resposta: chegou em partes, inteira.
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe(
      "Sua quarta de manhã é o único dia útil sem aula nem compromisso na agenda. O sábado à tarde também está livre.",
    );
    // Chegou ANTES do fim do turno: é a diferença entre ler enquanto nasce e esperar o turno todo.
    expect(body.indexOf("event: delta")).toBeLessThan(body.indexOf("event: result"));
    // O raciocínio do modelo NUNCA é texto da pessoa.
    expect(body).not.toContain("pensando alto");
    expect(body).toContain("event: result");
  });

  it("não transmite antes do recibo quando o turno tem alteração a executar", async () => {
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

    // Nenhum pedaço solto: ou não houve delta, ou houve UM com a frase inteira já auditada.
    for (const text of deltasOf(String(result.json))) expect(text).not.toBe("Pronto, ");
  });

  // Com a resposta pronta dava para conferir e recusar. Transmitindo, o que já saiu não volta —
  // então o porteiro segura o começo do texto até dar para julgar. A forma real do vazamento é um
  // bloco de protocolo ocupando a resposta inteira, e é essa que ele pega.
  it("não deixa vazar bloco de protocolo como texto, nem transmitindo", async () => {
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

  // Alguns modelos escrevem a tool call como marcação dentro do conteúdo. O caminho não-transmitido
  // já traduzia isso (assistantProvider); transmitir sem traduzir exporia a marcação como resposta.
  it("executa tool call em XML que chega pelo stream, em vez de mostrá-la", async () => {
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
    // A tool do XML foi de fato executada: o turno conta as duas chamadas, não só a estruturada.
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
    // só forma e números do enum conhecido — nenhum campo livre.
    const telemetry = JSON.parse(telemetryCalls[0]![1] as string) as Record<string, unknown>;
    expect(Object.keys(telemetry).length).toBeGreaterThan(0);
    for (const key of Object.keys(telemetry)) expect(TELEMETRY_FIELDS.has(key), key).toBe(true);
  });

  // ── CONTRATO · a telemetria precisa acusar QUEM gastou o tempo ────────────────────────────────
  // Sem isto, um turno de 12s em produção é só um número: não dá para saber se a culpa foi do
  // preflight, do modelo no loop, do banco ou de rodadas demais. O campo antigo `aiCallMs` era
  // ambíguo entre "uma chamada" e "todas", e só existia no caminho rápido.
  it("decompõe o tempo do turno em preflight, modelo e tools, e conta as inferências", async () => {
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
    // O preflight é uma inferência que a pessoa paga: conta junto, ou o total não acusa ninguém.
    expect(telemetry.modelCalls).toBe(3);
    expect(telemetry.preflightMs).toBeGreaterThanOrEqual(0);
    expect(telemetry.modelMsTotal).toBeGreaterThanOrEqual(telemetry.preflightMs);
    expect(telemetry.toolMsTotal).toBeGreaterThanOrEqual(0);
    // O preflight roda em Promise.all com a leitura do mapa. Cronometrar o PAR e chamar isso de
    // "preflight" atribuiria tempo de D1 ao modelo quando o banco fosse o ramo lento. Os dois ramos
    // são reportados separados; o caminho crítico é max(preflightMs, routineMapMs).
    // (Limite honesto desta asserção: ela prova a SEPARAÇÃO — um retorno ao cronômetro único faz o
    // campo sumir e o teste falhar — não a exatidão sob um D1 lento, que exigiria instrumentar o banco.)
    expect(telemetry.routineMapMs).toBeGreaterThanOrEqual(0);
    expect(Object.keys(telemetry)).toContain("routineMapMs");
    expect(telemetry.toolsetSize).toBeGreaterThan(0);
    expect(telemetry.round).toBe(2);
    // E o caminho de escrita continua sem carregar campo livre nenhum.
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
    // uma inferência por rodada até MAX_TOOL_ROUNDS (worker/lib/assistant.ts)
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
    // Antes, o AbortSignal só era conferido ENTRE chamadas — a inferência em si nunca recebia o
    // sinal, então "Parar" não cancelava o env.AI.run() já em andamento (só parava de ouvir o SSE).
    for (const signal of seenSignals) expect(signal).toBeInstanceOf(AbortSignal);
  });

  // O fast path de leitura mantém o GLM-4.7-Flash sem raciocínio oculto; o loop agentic usa
  // o GLM-5.3-Flash completo, portanto não recebe o tuning de desligamento do fast path.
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
    // Raciocínio DESLIGADO em tudo que não é o avançado. `reasoning_effort` é dialeto do GLM e só
    // vai para ele; o que vale para todos é `enable_thinking: false` (Gemma: 4961 ms → 333 ms).
    for (const { input } of rapidos) expect(input.chat_template_kwargs).toEqual({ enable_thinking: false });
    // O avançado é o ÚNICO que pensa — e é isso que ele custa. Fora do compilador, que também é
    // GLM-5.3 mas roda com o raciocínio desligado de propósito.
    for (const { input } of avancados) expect(input.chat_template_kwargs).toBeUndefined();
  });

  // O raciocínio (ligado à força no GLM-5.3-Flash) consome o mesmo orçamento de saída; 700 tokens
  // — o valor único antigo — cortava a resposta do modelo avançado antes do texto, a MESMA falha
  // MODEL_NO_OUTPUT do modelo padrão. Orçamentos distintos: 1536 (padrão, sem raciocínio) e 8192
  // (avançado, com raciocínio). O avançado subiu de 2048 porque numa chamada de LOTE ele repete
  // cada item na saída — uma lista de 80 livros são ~1,4 mil tokens só de argumento, e o corte
  // chegava no meio da tool call. `max_completion_tokens` é TETO, não alvo: resposta curta
  // continua curta. Reverter qualquer um dos dois traz a falha de volta.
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

  // ── REGRESSÃO PEGA NA REVISÃO ────────────────────────────────────────────────────────────────
  // No dia em que escrita focada de `reading` passou a começar no modelo rápido, ela herdou o teto
  // de 1536 — que existia para RESPOSTA DE TEXTO. Argumento de tool sai do mesmo bolso, e
  // `create_reading_list` com 80 livros são ~1.400 tokens só de argumento: o corte chega no meio da
  // tool call e o cadastro morre como resposta malformada. É a mesma falha que já custou o cadastro
  // no modelo avançado quando o teto dele era 2048.
  it("dá ao rápido um teto maior quando ele está escrevendo tool call, não só texto", async () => {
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

  // O avançado PENSA, e continua pensando — mas com teto. Medido em 2026-09-04 contra o Workers AI,
  // mesma rodada final e mesmas mensagens, 5 amostras por braço: sem knob, p50 31.372 ms e 1.329
  // tokens de saída; com `reasoning_effort: "low"`, p50 7.244 ms e 336 tokens. No corpus de 12 casos
  // do bench de ponta a ponta o acerto de estado final foi de 11/12 para 12/12, e a análise ampla —
  // a pergunta que motivou a rodada — caiu de 57,2 s para 17,0 s.
  //
  // O que este teste PROÍBE, e é a metade que importa: `chat_template_kwargs` no avançado. Desligar
  // o raciocínio do GLM-5.3 não o desliga — faz ele derramar o rascunho como resposta (medido:
  // texto em inglês começando por "Let me analyze the user's routine", e uma passada com `</think>`
  // literal no meio do texto). Constranger é o contrato; desligar é o defeito.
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

// ─────────────────────────────────────────────────────────────────────────────────────────────
// CONTRATO · o turno não gasta uma inferência para descobrir onde as coisas ficam.
//
// O desenho anterior mandava o modelo chamar get_routine_map antes de decidir a fonte de destino,
// e isso é a primeira coisa que quase todo pedido de escrita precisa saber. Era uma rodada
// inteira do modelo avançado, com raciocínio ligado, gasta numa query D1 de alguns milissegundos.

describe("assistant turn cost", () => {
  // ── CONTRATO NOVO (substitui "todo caminho agentic vai ao avançado") ─────────────────────────
  //
  // O contrato antigo dizia que qualquer turno agentic precisava do 5.3 porque ele resolve
  // referente, capability e argumento. A medição de ponta a ponta (scripts/assistant-e2e-bench.ts,
  // com resultados de tool REALISTAS: id inexistente devolve not_found, como no Worker) mostrou que
  // isso não vale para toda escrita determinada — mas vale para Agenda.
  //
  // LIÇÃO CARA, registrada aqui de propósito: a primeira versão deste benchmark tinha o ORACLE de
  // data errado. 2026-09-02 é quarta, logo "sexta" é 2026-09-04 — e o oracle exigia 2026-09-05,
  // que é sábado. Ele reprovava justamente quem acertava. Uma afirmação sobre data relativa não se
  // confere de cabeça: calcula-se. Enquanto o oracle esteve errado, a conclusão sobre qual modelo
  // era melhor ficou INVERTIDA.
  //
  // A régua agora é a COMPLEXIDADE, e não o `mode` nem uma allowlist de domínios: trabalho local
  // — escrita ou leitura, de qualquer estrutura — é do agente padrão; o avançado fica com o que
  // atravessa a rotina, com a análise e com a incerteza semântica, e é também o fallback.
  // Dividido em dois casos de propósito: cada harness custa ~5s e seis deles estouram o teto de
  // 20s do vitest — o mesmo motivo pelo qual o teste que este substitui já vivia no limite.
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

  // UM CASO POR `it`, e não um laço dentro de um só: cada harness sobe um D1 e roda as migrations
  // (~5 s), então três casos num teste ficam a um passo do teto de 20 s do vitest — e viviam
  // estourando dele quando qualquer coisa no caminho quente ficava um pouco mais cara. O laço
  // economizava linhas e pagava com um teste que falhava por relógio, não por comportamento.

  // Trabalho LOCAL — de qualquer estrutura, e agora inclusive Agenda, que a régua antiga excluía
  // por domínio. A exclusão por domínio era uma segunda régua paralela; hoje existe uma só.
  for (const concept of ["tasks", "rhythm", "completion", "agenda"] as const) {
    it(`começa no modelo padrão uma escrita local de ${concept}`, async () => {
      const modelos = await modelosDe("Crie uma tarefa amanhã", { ...base, mode: "write", concept, scope: "focused" });
      // O turno COMEÇA no rápido. Este mock nunca executa mutação nenhuma, então a escalação
      // dispara logo depois e a rodada seguinte é do avançado — o comportamento certo, e a razão
      // de a asserção ser sobre a primeira inferência e não sobre todas.
      expect(modelos[0]).toBe(ASSISTANT_DEFAULT_MODEL);
    });
  }

  // O AVANÇADO VIROU FALLBACK: fica com o que atravessa a rotina, com a análise e com a incerteza
  // semântica. Nenhuma inferência do padrão nesses turnos.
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
    it(`guarda o avançado para ${nome}`, async () => {
      const modelos = await modelosDe("Analise minha semana inteira, conflitos e sobrecarga", intent);
      expect(modelos.length).toBeGreaterThan(0);
      expect(modelos.every((model) => model === ASSISTANT_ADVANCED_MODEL)).toBe(true);
    });
  }

  // O atalho de leitura determinística continua no rápido DE PROPÓSITO: o Worker já resolveu o dado
  // no snapshot, então o modelo só compara e explica.
  it("mantém a leitura determinística no rápido, sem passar pelo loop", async () => {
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

  // ── A escalação existe e é de UMA via ────────────────────────────────────────────────────────
  // Um turno de escrita que começou no rápido e terminou sem nenhuma mutação bem-sucedida é
  // incapacidade, não auto-correção: a segunda tentativa recebe o avançado, com o contexto e os
  // resultados de tool já obtidos preservados — o trabalho feito não se repete.
  it("escala do rápido para o avançado quando a escrita não se concretiza, preservando o contexto", async () => {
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
          // 1ª rodada: o rápido desiste sem executar nada → escala.
          if (modelos.length === 1)
            return { choices: [{ message: { content: "Não consegui fazer isso.", tool_calls: [] } }] };
          // 2ª: o avançado executa. Da 3ª em diante responde texto, senão o loop criaria uma tarefa por rodada.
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
    // O avançado herda o turno inteiro em vez de recomeçar do zero.
    expect(tamanhoDoContextoNaEscalada).toBeGreaterThan(3);
    expect(
      await h.db.prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id='tasks-1'").first<{ n: number }>(),
    ).toEqual({ n: 1 });
  });

  it("entrega o mapa da rotina no prompt em vez de cobrar uma rodada por ele", async () => {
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

    // a fonte real da conta chega ao modelo pelo prompt, com id e título, antes da primeira rodada
    const comMapa = prompts.filter((prompt) => prompt.includes("Faculdade"));
    expect(comMapa.length).toBeGreaterThan(0);
    expect(comMapa[0]).toContain(fonte.json.source.id as string);
    expect(comMapa[0]).toContain("get_routine_map");
  });

  it("não vaza o mapa de uma conta no turno de outra", async () => {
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

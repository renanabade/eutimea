// tests/assistantReceipt.test.ts — SUCESSO PARCIAL NÃO É SUCESSO, E RETRY NÃO DUPLICA.
//
// O turno inteiro se resumia a `mutation_confirmed`, um booleano que nascia de "houve pelo menos um
// efeito". Com ele, 15 de 15, 11 de 15 e "já estava aplicado" chegavam idênticos à pessoa — e um
// lote que morresse no meio ainda podia terminar em "Pronto!".
//
// A idempotência tinha o mesmo tipo de buraco: a chave era `request_id + ordinal da tool call`, e o
// cliente gera um `request_id` NOVO a cada envio. Um retry do mesmo pedido chegava como turno
// inédito e reaplicava tudo.
//
// Estes testes provam as duas coisas no banco, que é o único lugar onde elas são verdade.

import { afterEach, describe, expect, it } from "vitest";
import { AssistantExecutionLedger, assistantEffectId, assistantPlanId } from "../worker/lib/assistantReceipt";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

describe("recibo de execução", () => {
  it("distingue completo, parcial, nenhum e já aplicado", () => {
    const completo = new AssistantExecutionLedger("p");
    completo.record({ id: "a", capability: "create_task", outcome: "applied" });
    completo.record({ id: "b", capability: "create_task", outcome: "applied" });
    expect(completo.close()).toMatchObject({ outcome: "complete", requested: 2, succeeded: 2, failed: 0 });

    const parcial = new AssistantExecutionLedger("p");
    parcial.record({ id: "a", capability: "create_task", outcome: "applied" });
    parcial.record({ id: "b", capability: "create_task", outcome: "failed", error: "limit_reached" });
    expect(parcial.close()).toMatchObject({ outcome: "partial", requested: 2, succeeded: 1, failed: 1 });

    const nenhum = new AssistantExecutionLedger("p");
    nenhum.record({ id: "a", capability: "create_event", outcome: "refused", error: "tool_not_allowed" });
    expect(nenhum.close()).toMatchObject({ outcome: "none", succeeded: 0, skipped: 1 });

    const repetido = new AssistantExecutionLedger("p");
    repetido.record({ id: "a", capability: "create_task", outcome: "already_applied" });
    expect(repetido.close()).toMatchObject({ outcome: "already_applied", succeeded: 1 });
  });

  it("nunca rebaixa um efeito aplicado por uma tentativa posterior que falhou", () => {
    const ledger = new AssistantExecutionLedger("p");
    ledger.record({ id: "a", capability: "create_task", outcome: "applied" });
    ledger.record({ id: "a", capability: "create_task", outcome: "failed", error: "not_found" });
    expect(ledger.close()).toMatchObject({ requested: 1, succeeded: 1, failed: 0 });
  });

  // O id do envio é estável num retry de transporte e novo numa nova ação deliberada. Profundidade
  // do histórico não serve: o cliente satura em oito turnos e conversas novas também começam igual.
  it("dá o mesmo plano a um retry e um plano diferente a uma repetição legítima", async () => {
    const retry = await assistantPlanId("u1", "request-123");
    expect(await assistantPlanId("u1", "request-123")).toBe(retry);
    expect(await assistantPlanId("u1", "request-456")).not.toBe(retry);
    expect(await assistantPlanId("u2", "request-123")).not.toBe(retry);
  });

  it("dá o mesmo id ao mesmo efeito, independentemente da ordem em que foi chamado", async () => {
    const plano = "plan_x";
    const primeiro = await assistantEffectId(plano, "create_task", '{"title":"A"}');
    expect(await assistantEffectId(plano, "create_task", '{"title":"A"}')).toBe(primeiro);
    expect(await assistantEffectId(plano, "create_task", '{"title":"B"}')).not.toBe(primeiro);
  });
});

async function contaPaga(harness: Harness) {
  const user = await harness.createUser();
  await harness.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  await harness.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
    )
    .bind(user.id)
    .run();
  return user;
}

describe("recibo ponta a ponta", () => {
  // CASO 9 do briefing: parte das operações falha. A resposta precisa dizer quantas de quantas.
  it("reporta sucesso parcial como parcial, nunca como pronto", async () => {
    let round = 0;
    h = await makeHarness({
      AI: {
        run: async () => {
          round += 1;
          if (round === 1) {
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
                          arguments: JSON.stringify({ source_id: "tasks-1", title: "Pagar internet" }),
                        },
                      },
                      {
                        id: "c2",
                        function: {
                          name: "create_task",
                          arguments: JSON.stringify({ source_id: "tasks-1", title: "Pagar luz" }),
                        },
                      },
                      // Fonte inexistente: uma falha real de tool, no meio de um lote que funcionou.
                      {
                        id: "c3",
                        function: {
                          name: "create_task",
                          arguments: JSON.stringify({ source_id: "tasks-inexistente", title: "Pagar água" }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          }
          return { choices: [{ message: { content: "Pronto, cadastrei tudo!", tool_calls: [] } }] };
        },
      },
    });
    const user = await contaPaga(h);

    const result = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: "cria estas tarefas: Pagar internet; Pagar luz; Pagar água",
      request_id: crypto.randomUUID(),
    });
    expect(result.status).toBe(200);
    expect(result.json.receipt).toMatchObject({ outcome: "partial", requested: 3, succeeded: 2, failed: 1 });
    // O "Pronto, cadastrei tudo!" do modelo NÃO chega à pessoa quando o resultado foi parcial.
    expect(result.json.message).not.toContain("tudo");
    expect(result.json.message).toContain("2 de 3");
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM source_items WHERE user_id=?1")
        .bind(user.id)
        .first<{ n: number }>(),
    ).toEqual({ n: 2 });
  });

  // Retry de transporte reapresenta o mesmo envio, portanto conserva request_id.
  it("não duplica efeitos quando o mesmo envio é repetido", async () => {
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
                            arguments: JSON.stringify({ source_id: "tasks-1", title: "Pagar internet" }),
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
    const user = await contaPaga(h);
    const message = "cria a tarefa pagar internet";

    const requestId = crypto.randomUUID();
    const primeiro = await h.request(user.token, "POST", "/api/assistant/chat", { message, request_id: requestId });
    expect(primeiro.json.receipt).toMatchObject({ outcome: "complete", succeeded: 1 });
    const segundo = await h.request(user.token, "POST", "/api/assistant/chat", { message, request_id: requestId });
    expect(segundo.json.receipt).toMatchObject({ outcome: "already_applied", succeeded: 1 });

    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM source_items WHERE user_id=?1")
        .bind(user.id)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
  });

  it("um pedido novo não colide quando o histórico já saturou em oito turnos", async () => {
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
                            arguments: JSON.stringify({ source_id: "tasks-1", title: "Comprar leite" }),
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
    const user = await contaPaga(h);
    const message = "cria a tarefa comprar leite";

    const history = Array.from({ length: 8 }, (_, index) => ({ role: "user" as const, content: `turno ${index}` }));
    await h.request(user.token, "POST", "/api/assistant/chat", {
      message,
      request_id: crypto.randomUUID(),
      history,
    });
    const segundo = await h.request(user.token, "POST", "/api/assistant/chat", {
      message,
      request_id: crypto.randomUUID(),
      history,
    });
    expect(segundo.status).toBe(200);
    expect(segundo.json.receipt).toMatchObject({ outcome: "complete" });

    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM source_items WHERE user_id=?1")
        .bind(user.id)
        .first<{ n: number }>(),
    ).toEqual({ n: 2 });
  });
});

// tests/assistantReceipt.test.ts: PARTIAL SUCCESS IS NOT SUCCESS, AND RETRY DOES NOT DUPLICATE.
//
// The whole turn boiled down to `mutation_confirmed`, a boolean born from "there was at least one effect". With it,
// 15 of 15, 11 of 15 and "was already applied" reached the person identically, and a batch that died midway could
// still end in "Pronto!".
//
// Idempotency had the same kind of hole: the key was `request_id + tool call ordinal`, and the client generates a
// NEW `request_id` on each send. A retry of the same request arrived as a brand new turn and reapplied everything.
//
// These tests prove both things in the database, which is the only place where they are true.

import { afterEach, describe, expect, it } from "vitest";
import { AssistantExecutionLedger, assistantEffectId, assistantPlanId } from "../worker/lib/assistantReceipt";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

describe("execution receipt", () => {
  it("distinguishes complete, partial, none and already applied", () => {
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

  it("never downgrades an applied effect because of a later attempt that failed", () => {
    const ledger = new AssistantExecutionLedger("p");
    ledger.record({ id: "a", capability: "create_task", outcome: "applied" });
    ledger.record({ id: "a", capability: "create_task", outcome: "failed", error: "not_found" });
    expect(ledger.close()).toMatchObject({ requested: 1, succeeded: 1, failed: 0 });
  });

  // The send id is stable on a transport retry and new on a new deliberate action. History depth does not work: the
  // client saturates at eight turns and new conversations also start the same.
  it("gives the same plan to a retry and a different plan to a legitimate repetition", async () => {
    const retry = await assistantPlanId("u1", "request-123");
    expect(await assistantPlanId("u1", "request-123")).toBe(retry);
    expect(await assistantPlanId("u1", "request-456")).not.toBe(retry);
    expect(await assistantPlanId("u2", "request-123")).not.toBe(retry);
  });

  it("gives the same id to the same effect, regardless of the order it was called in", async () => {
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
  // CASE 9 of the brief: part of the operations fail. The response must say how many of how many.
  it("reports partial success as partial, never as done", async () => {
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
                      // Nonexistent source: a real tool failure in the middle of a batch that worked.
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
    // The model's "Pronto, cadastrei tudo!" does NOT reach the person when the result was partial.
    expect(result.json.message).not.toContain("tudo");
    expect(result.json.message).toContain("2 de 3");
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM source_items WHERE user_id=?1")
        .bind(user.id)
        .first<{ n: number }>(),
    ).toEqual({ n: 2 });
  });

  // A transport retry re-presents the same send, so it keeps request_id.
  it("does not duplicate effects when the same send is repeated", async () => {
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

  it("a new request does not collide when history has already saturated at eight turns", async () => {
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

import { afterEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { applyMigrationsChain, makeHarness, type Harness } from "./helpers/worker";
import { __resetCryptoCachesForTests } from "../worker/lib/contentCrypto";
import app from "../worker/index";

let h: Harness;
const KEK = randomBytes(32).toString("base64");
afterEach(async () => {
  await h?.dispose();
});
async function setup(
  run = async () => ({ choices: [{ message: { content: "Resposta sintética.", tool_calls: [] } }] }),
) {
  h = await makeHarness({ CONTENT_KEK: KEK, AI: { run } });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), user.id)
    .run();
  return user;
}
async function create(token: string) {
  const res = await h.request(token, "POST", "/api/assistant/conversations", {});
  expect(res.status).toBe(201);
  return res.json.conversation.id as string;
}
describe("private Assistant conversations", () => {
  it("closes a lost streaming connection with interrupted state confirmed in waitUntil", async () => {
    const user = await setup();
    const id = await create(user.token);
    const request_id = crypto.randomUUID();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const jobs: Promise<unknown>[] = [];
    const response = await app.fetch(
      new Request("http://test/api/assistant/chat/stream", {
        method: "POST",
        headers: { cookie: `eut_session=${user.token}`, "content-type": "application/json" },
        body: JSON.stringify({ conversation_id: id, request_id, message: "Como está minha semana?" }),
      }),
      {
        DB: h.db,
        CONTENT_KEK: KEK,
        SESSION_SECRET: "test-secret",
        APP_ENV: "test",
        AI: {
          run: async () => {
            await gate;
            return { choices: [{ message: { content: "Resposta sintética.", tool_calls: [] } }] };
          },
        },
      } as never,
      {
        waitUntil: (job: Promise<unknown>) => jobs.push(job),
        passThroughOnException() {},
      } as unknown as ExecutionContext,
    );
    const reader = response.body!.getReader();
    await reader.read();
    const cancelled = reader.cancel();
    release();
    await cancelled;
    await Promise.all(jobs);
    // Awaits completion in RED too, so teardown does not close D1 during the write.
    let state = "pending";
    for (let i = 0; i < 100 && state === "pending"; i++) {
      state = (await h.db
        .prepare("SELECT state FROM assistant_messages WHERE user_id=?1 AND request_id=?2 AND role='assistant'")
        .bind(user.id, request_id)
        .first<{ state: string }>())!.state;
      if (state === "pending") await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(jobs).toHaveLength(1);
    expect(state).toBe("interrupted");
  });
  it("serializes concurrent sends without duplicating messages or running a second request", async () => {
    let started!: () => void;
    let release!: () => void;
    let calls = 0;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const user = await setup(async () => {
      calls++;
      started();
      await gate;
      return { choices: [{ message: { content: "Resposta sintética.", tool_calls: [] } }] };
    });
    const id = await create(user.token);
    const body = { conversation_id: id, request_id: crypto.randomUUID(), message: "Como está minha semana?" };
    const first = h.request(user.token, "POST", "/api/assistant/chat", body);
    const repeated = h.request(user.token, "POST", "/api/assistant/chat", body);
    await entered;
    expect(
      (
        await h.request(user.token, "POST", "/api/assistant/chat", {
          ...body,
          request_id: crypto.randomUUID(),
          message: "Outro pedido",
        })
      ).status,
    ).toBe(409);
    release();
    const responses = await Promise.all([first, repeated]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 202]);
    expect(calls).toBe(1);
    expect((await h.request(user.token, "GET", `/api/assistant/conversations/${id}`)).json.messages).toHaveLength(2);
  });
  it("fails closed when the key of an encrypted conversation is lost", async () => {
    const user = await setup();
    const id = await create(user.token);
    __resetCryptoCachesForTests(); // A new deploy also loses the in-memory DEKs of the previous isolate.
    const response = await h.requestWithEnv(
      { CONTENT_KEK: undefined },
      user.token,
      "PATCH",
      `/api/assistant/conversations/${id}`,
      { title: "Não gravar em claro" },
    );
    expect(response.status).toBe(503);
    const raw = await h.db
      .prepare("SELECT * FROM assistant_conversations WHERE user_id=?1 AND id=?2")
      .bind(user.id, id)
      .first();
    expect(JSON.stringify(raw)).not.toContain("Não gravar em claro");
  });
  it("recovers an abandoned request as interrupted without keeping the attempt's charge", async () => {
    const user = await setup();
    const id = await create(user.token);
    const request_id = crypto.randomUUID();
    await h.request(user.token, "POST", "/api/assistant/chat", {
      conversation_id: id,
      request_id,
      message: "Como está minha semana?",
    });
    await h.db
      .prepare(
        "UPDATE assistant_messages SET state='pending',updated_at='2020-01-01T00:00:00.000Z' WHERE user_id=?1 AND request_id=?2 AND role='assistant'",
      )
      .bind(user.id, request_id)
      .run();
    const recovered = await h.request(user.token, "POST", "/api/assistant/chat", {
      conversation_id: id,
      request_id,
      message: "Como está minha semana?",
    });
    expect(recovered.json.state).toBe("interrupted");
    expect((await h.request(user.token, "GET", "/api/assistant/status")).json.trial_remaining).toBe(0);
  });
  it("allows reading history even when the inference limit has been reached", async () => {
    const user = await setup();
    const response = await h.requestWithEnv(
      { RL_ASSISTANT: { limit: async () => ({ success: false }) } },
      user.token,
      "GET",
      "/api/assistant/conversations",
    );
    expect(response.status).toBe(200);
  });
  it("creates, paginates, renames and deletes only conversations of one's own account", async () => {
    const user = await setup();
    const other = await h.createUser();
    const first = await create(user.token);
    const second = await create(user.token);
    expect((await h.request(other.token, "GET", `/api/assistant/conversations/${first}`)).status).toBe(404);
    expect(
      (await h.request(other.token, "PATCH", `/api/assistant/conversations/${first}`, { title: "Intruso" })).status,
    ).toBe(404);
    expect((await h.request(other.token, "DELETE", `/api/assistant/conversations/${first}`)).status).toBe(404);
    expect(
      (await h.request(user.token, "PATCH", `/api/assistant/conversations/${first}`, { title: "Plano sintético" }))
        .status,
    ).toBe(200);
    const page = await h.request(user.token, "GET", "/api/assistant/conversations?limit=1");
    expect(page.json.conversations).toHaveLength(1);
    const next = await h.request(
      user.token,
      "GET",
      `/api/assistant/conversations?limit=1&cursor=${encodeURIComponent(page.json.next_cursor)}`,
    );
    expect(new Set([...page.json.conversations, ...next.json.conversations].map((c: { id: string }) => c.id))).toEqual(
      new Set([first, second]),
    );
    expect((await h.request(user.token, "DELETE", `/api/assistant/conversations/${first}`)).status).toBe(204);
    expect((await h.request(user.token, "GET", `/api/assistant/conversations/${first}`)).status).toBe(404);
  });
  it("persists before inference and recovers the response before repeating a charge or effects", async () => {
    let calls = 0;
    let conversation = "";
    let owner = "";
    const user = await setup(async () => {
      calls++;
      const stored = await h.db
        .prepare("SELECT role FROM assistant_messages WHERE user_id=?1 AND conversation_id=?2 AND role='user'")
        .bind(owner, conversation)
        .all();
      expect(stored.results).toHaveLength(1);
      return { choices: [{ message: { content: "Resposta sintética.", tool_calls: [] } }] };
    });
    owner = user.id;
    conversation = await create(user.token);
    const body = { conversation_id: conversation, request_id: crypto.randomUUID(), message: "Como está minha semana?" };
    const result = await h.request(user.token, "POST", "/api/assistant/chat", body);
    expect(result.status).toBe(200);
    const callsBeforeReplay = calls;
    expect((await h.request(user.token, "POST", "/api/assistant/chat", body)).json).toEqual(result.json);
    expect(calls).toBe(callsBeforeReplay);
    const loaded = await h.request(user.token, "GET", `/api/assistant/conversations/${conversation}`);
    expect(loaded.json.conversation.title).toBe(body.message);
    expect(loaded.json.messages.map((m: { content: string }) => m.content)).toEqual([
      body.message,
      "Resposta sintética.",
    ]);
    expect((await h.request(user.token, "GET", "/api/assistant/status")).json.trial_remaining).toBe(0);
    const changed = await h.request(user.token, "POST", "/api/assistant/chat", { ...body, message: "Outro pedido" });
    expect(changed.status).toBe(409);
  });
  it("encrypts title, messages and result, exports readably and cascade deletes", async () => {
    const user = await setup();
    const id = await create(user.token);
    await h.request(user.token, "POST", "/api/assistant/chat", {
      conversation_id: id,
      request_id: crypto.randomUUID(),
      message: "Me ajude com MARCADOR-PRIVADO",
    });
    for (const table of ["assistant_conversations", "assistant_messages"]) {
      const raw = await h.db.prepare(`SELECT * FROM ${table} WHERE user_id=?1`).bind(user.id).all();
      expect(JSON.stringify(raw)).not.toContain("MARCADOR-PRIVADO");
      expect(JSON.stringify(raw)).not.toContain("Resposta sintética");
    }
    const exported = await h.request(user.token, "GET", "/api/auth/export");
    expect(exported.json.assistant_conversations[0].title).toContain("MARCADOR-PRIVADO");
    expect(exported.json.assistant_messages[0].content).toContain("MARCADOR-PRIVADO");
    expect((await h.request(user.token, "DELETE", "/api/auth/me", {})).status).toBe(200);
    expect(
      (await h.db.prepare("SELECT * FROM assistant_messages WHERE user_id=?1").bind(user.id).all()).results,
    ).toEqual([]);
  });
  it("0069 preserves existing content and encryption when migrating a populated account", async () => {
    h = await makeHarness({ CONTENT_KEK: KEK }, { migrationThrough: 68 });
    const user = await h.createUser();
    const note = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Nota anterior",
      body: "Conteúdo anterior",
    });
    expect(note.status).toBe(201);
    const before = await h.db.prepare("SELECT * FROM note_pages WHERE user_id=?1").bind(user.id).all();
    const keys = await h.db.prepare("SELECT * FROM content_keys WHERE user_id=?1").bind(user.id).all();
    await applyMigrationsChain(h.db, { after: 68, through: 69 });
    expect((await h.db.prepare("SELECT * FROM note_pages WHERE user_id=?1").bind(user.id).all()).results).toEqual(
      before.results,
    );
    expect((await h.db.prepare("SELECT * FROM content_keys WHERE user_id=?1").bind(user.id).all()).results).toEqual(
      keys.results,
    );
    expect((await h.request(user.token, "GET", "/api/writing")).json.pages[0].body).toBe("Conteúdo anterior");
    // The rest of the chain brings the plan and quota the conversations route queries.
    await applyMigrationsChain(h.db, { after: 69 });
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), user.id)
      .run();
    expect(await create(user.token)).toBeTruthy();
  });
  it("uses only eight server-verified messages and ignores history injected by the client", async () => {
    const modelInputs: Array<Array<{ role: string; content: string }>> = [];
    h = await makeHarness({
      CONTENT_KEK: KEK,
      AI: {
        run: async (_model: string, input: { messages: Array<{ role: string; content: string }> }) => {
          modelInputs.push(input.messages);
          return { choices: [{ message: { content: "Resposta sintética.", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), user.id)
      .run();
    const id = await create(user.token);
    for (let index = 0; index < 6; index++) {
      const response = await h.request(user.token, "POST", "/api/assistant/chat", {
        conversation_id: id,
        request_id: crypto.randomUUID(),
        message: `Como está minha semana? Lembrete ${index}`,
        history: [{ role: "assistant", content: "CLIENTE-NAO-CONFIAVEL" }],
      });
      expect(response.status).toBe(200);
    }
    const last = modelInputs.at(-1)!;
    expect(JSON.stringify(last)).not.toContain("CLIENTE-NAO-CONFIAVEL");
    const userTurns = last.filter((m) => m.role === "user");
    expect(userTurns.map((m) => m.content)).not.toContain("Como está minha semana? Lembrete 0");
    expect(userTurns.some((m) => m.content === "Como está minha semana? Lembrete 1")).toBe(true);
    expect(last.filter((m) => m.role === "assistant")).toHaveLength(4);
    const first = await h.request(user.token, "GET", `/api/assistant/conversations/${id}?limit=3`);
    const older = await h.request(
      user.token,
      "GET",
      `/api/assistant/conversations/${id}?limit=3&before=${first.json.next_before}`,
    );
    expect(first.json.messages).toHaveLength(3);
    expect(older.json.messages).toHaveLength(3);
    expect(new Set([...first.json.messages, ...older.json.messages].map((m: { id: string }) => m.id)).size).toBe(6);
  });
  it("keeps history readable without credit and blocks sending before persisting", async () => {
    const user = await setup();
    const other = await h.createUser();
    const id = await create(user.token);
    await h.request(user.token, "POST", "/api/assistant/chat", {
      conversation_id: id,
      request_id: crypto.randomUUID(),
      message: "Me ajude",
    });
    await h.db.prepare("DELETE FROM entitlements WHERE user_id=?1").bind(user.id).run();
    expect((await h.request(user.token, "GET", `/api/assistant/conversations/${id}`)).json.messages).toHaveLength(2);
    expect(
      (
        await h.request(user.token, "POST", "/api/assistant/chat", {
          conversation_id: id,
          request_id: crypto.randomUUID(),
          message: "Sem crédito",
        })
      ).status,
    ).toBe(402);
    expect(
      (
        await h.request(other.token, "POST", "/api/assistant/chat", {
          conversation_id: id,
          request_id: crypto.randomUUID(),
          message: "Intruso",
        })
      ).status,
    ).toBe(404);
    expect((await h.request(user.token, "GET", `/api/assistant/conversations/${id}`)).json.messages).toHaveLength(2);
  });
  it("interrupts an in-progress request, keeps the user message and does not run it again", async () => {
    let entered!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let calls = 0;
    const user = await setup(async () => {
      calls++;
      entered();
      await blocked;
      return { choices: [{ message: { content: "Resposta sintética.", tool_calls: [] } }] };
    });
    const id = await create(user.token);
    const request_id = crypto.randomUUID();
    const body = { conversation_id: id, request_id, message: "Como está minha semana?" };
    const sending = h.request(user.token, "POST", "/api/assistant/chat/stream", body);
    await started;
    expect((await h.request(user.token, "POST", "/api/assistant/chat", body)).json.state).toBe("pending");
    expect((await h.request(user.token, "DELETE", `/api/assistant/conversations/${id}`)).status).toBe(409);
    expect(
      (await h.request(user.token, "POST", `/api/assistant/conversations/${id}/requests/${request_id}/stop`, {}))
        .status,
    ).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 650));
    resume();
    expect((await sending).json).toContain("event: cancelled");
    const loaded = await h.request(user.token, "GET", `/api/assistant/conversations/${id}`);
    expect(loaded.json.messages.map((m: { state: string }) => m.state)).toEqual(["completed", "interrupted"]);
    expect((await h.request(user.token, "POST", "/api/assistant/chat", body)).json.state).toBe("interrupted");
    expect(calls).toBe(1);
    expect((await h.request(user.token, "GET", "/api/assistant/status")).json.trial_remaining).toBe(0);
  });
  it.each(["cancelled", "failed"])(
    "stores the receipt of a confirmed effect before %s and recovers it without duplicating the effect",
    async (outcome) => {
      let atSecond!: () => void;
      let release!: () => void;
      let sourceId = "";
      const entered = new Promise<void>((resolve) => {
        atSecond = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      h = await makeHarness({
        CONTENT_KEK: KEK,
        AI: {
          run: async (_model: string, input: { messages?: Array<{ role: string }> }) => {
            if ((input.messages ?? []).some((m) => m.role === "tool")) {
              atSecond();
              await gate;
              if (outcome === "failed") throw new Error("synthetic_provider_failure");
              return { choices: [{ message: { content: "Pronto.", tool_calls: [] } }] };
            }
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "task",
                        function: {
                          name: "create_task",
                          arguments: JSON.stringify({ source_id: sourceId, title: "Pagar internet sintética" }),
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
        .bind(crypto.randomUUID(), user.id)
        .run();
      const id = await create(user.token);
      sourceId = (
        await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Tarefas QA", category_ids: [] })
      ).json.source.id;
      const request_id = crypto.randomUUID();
      const body = { conversation_id: id, request_id, message: "cria a tarefa pagar internet sintética" };
      const sending = h.request(user.token, "POST", "/api/assistant/chat/stream", body);
      await entered;
      if (outcome === "cancelled")
        await h.request(user.token, "POST", `/api/assistant/conversations/${id}/requests/${request_id}/stop`, {});
      await new Promise((resolve) => setTimeout(resolve, 650));
      release();
      expect((await sending).json).toContain(outcome === "cancelled" ? '"succeeded":1' : "event: error");
      const loaded = await h.request(user.token, "GET", `/api/assistant/conversations/${id}`);
      expect(loaded.json.messages.at(-1).result.receipt).toMatchObject({
        succeeded: 1,
        outcome: outcome === "cancelled" ? "cancelled" : "complete",
      });
      const replay = await h.request(user.token, "POST", "/api/assistant/chat", body);
      expect(replay.json.message.result.receipt.succeeded).toBe(1);
      expect(
        (
          await h.db
            .prepare("SELECT COUNT(*) n FROM source_items WHERE user_id=?1 AND source_id=?2")
            .bind(user.id, sourceId)
            .first<{ n: number }>()
        )?.n,
      ).toBe(1);
    },
  );
});

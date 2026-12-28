import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import type { Env } from "../worker/env";
import { advanceRun } from "../worker/assistant/runtime";
import { loadRun, saveRun } from "../worker/assistant/store";
import { capability } from "../worker/assistant/catalog";

let h: Harness;
afterEach(async () => {
  vi.useRealTimers();
  await h?.dispose();
});
const tool = (name: string, args: unknown) => ({
  choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }],
});
async function setup(
  run: (...args: any[]) => Promise<unknown>,
  authorization = "auto",
  message = "Anota as coisas que eu preciso comprar amanhã.",
) {
  const ai = { run };
  h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), user.id)
    .run();
  const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
  const started = await h.request(user.token, "POST", "/api/assistant/runs", {
    conversation_id: conversation.json.conversation.id,
    request_id: crypto.randomUUID(),
    message,
    authorization,
  });
  expect(started.status).toBe(201);
  const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
  const id = started.json.run.id as string;
  return {
    user,
    id,
    env,
    load: async () => (await loadRun(env, user.id, id))!,
    advance: () => advanceRun(env, user.id, id),
  };
}
describe("assistant efficiency regressions", () => {
  it("shows the complete answer accompanying finish and binds the actual question to a reply", async () => {
    const message = "Você pode usar uma grade separada para o vestibular. A que horas começa?";
    const response = tool("finish", { message: "Aguardando horário.", completed: [], pending: [], question: true });
    Object.assign(response.choices[0].message, { content: message });
    const s = await setup(async () => response);
    await s.advance();
    const r = await s.load();
    expect(r.checkpoint.message).toBe(message);
    expect(r.checkpoint.pending_prompt?.question).toBe(message);
    expect(r.checkpoint.turns?.at(-1)?.content).toBe(message);
  });
  it("prepares authorization, plan and exact tools in one inference", async () => {
    const s = await setup(async () =>
      tool("authorize_goal", {
        intent: "organize",
        user_quote: "Anota as coisas",
        steps: [{ id: "buy", description: "Registrar compras" }],
        capabilities: ["create_source", "shopping_item_create"],
      }),
    );
    await s.advance();
    const { checkpoint: c } = await s.load();
    expect(c.authorization).toBe("organize");
    expect(c.steps).toEqual([{ id: "buy", description: "Registrar compras", status: "pending" }]);
    expect(c.discovered).toEqual(expect.arrayContaining(["create_source", "shopping_item_create"]));
  });
  it("accepts a natural request to keep a schedule here without a magic CRUD verb", async () => {
    const message = "Quero que fique aqui pra eu acompanhar. É pro vestibular. Começo às 19h.";
    const s = await setup(
      async () => tool("authorize_goal", { intent: "organize", user_quote: "Quero que fique aqui pra eu acompanhar" }),
      "auto",
      message,
    );
    await s.advance();
    expect((await s.load()).checkpoint.authorization).toBe("organize");
  });
  it.each([
    [
      "Quero me organizar pra estudar.\nSegunda: matemática 90 min.",
      "Quero me organizar pra estudar; Segunda: matematica 90 min",
      "organize",
    ],
    ["Não quero que você crie\nnada", "crie nada", "auto"],
    ["Quero me organizar pra estudar.\nSegunda: matemática 90 min.", "Quero me organizar... matemática 90 min", "auto"],
  ])(
    "accepts formatting differences without losing negation or accepting omitted words: %s",
    async (message, user_quote, expected) => {
      const s = await setup(async () => tool("authorize_goal", { intent: "organize", user_quote }), "auto", message);
      await s.advance();
      expect((await s.load()).checkpoint.authorization).toBe(expected);
    },
  );
  it("keeps an approved goal and its plan when asked about progress", async () => {
    const s = await setup(async () =>
      tool("finish", {
        message: "Ainda estou organizando.",
        completed: [],
        pending: ["Registrar compras"],
        question: false,
      }),
    );
    const r = await s.load();
    r.checkpoint.authorization = "organize";
    r.checkpoint.authorization_evidence = "Anota as coisas";
    r.checkpoint.steps = [{ id: "buy", description: "Registrar compras", status: "pending" }];
    await saveRun(s.env, r.row, r.checkpoint, "paused");
    const resumed = await h.request(s.user.token, "POST", `/api/assistant/runs/${s.id}/resume`, {
      answer: "Você terminou?",
    });
    expect(resumed.status).toBe(200);
    const current = await s.load();
    expect(current.checkpoint.authorization).toBe("organize");
    expect(current.checkpoint.plan_revision_required).not.toBe(true);
  });
  it.each(["Começo às 19h", "Não faça nada ainda"])(
    "interprets a detail against an authorized goal without overriding a refusal: %s",
    async (answer) => {
      const s = await setup(async () =>
        tool("authorize_goal", {
          intent: "organize",
          user_quote: answer,
          continues_goal: true,
          steps: [{ id: "study", description: "Organizar os estudos" }],
        }),
      );
      const r = await s.load();
      r.checkpoint.authorization = "organize";
      r.checkpoint.pending_prompt = {
        id: crypto.randomUUID(),
        question: "A que horas você começa?",
        proposal: "Organizar os estudos",
        revision: r.row.revision,
      };
      await saveRun(s.env, r.row, r.checkpoint, "waiting");
      expect((await h.request(s.user.token, "POST", `/api/assistant/runs/${s.id}/resume`, { answer })).status).toBe(
        200,
      );
      await s.advance();
      expect((await s.load()).checkpoint.authorization).toBe(answer.startsWith("Não") ? "auto" : "organize");
    },
  );
  it("carries the authorized goal into a correction after completion, within the same chat", async () => {
    const s = await setup(async () =>
      tool("authorize_goal", { intent: "organize", user_quote: "É à noite, depois das 20h", continues_goal: true }),
    );
    const first = await s.load();
    first.checkpoint.authorization = "organize";
    await saveRun(s.env, first.row, first.checkpoint, "completed");
    const next = await h.request(s.user.token, "POST", "/api/assistant/runs", {
      conversation_id: first.row.conversation_id,
      request_id: crypto.randomUUID(),
      message: "É à noite, depois das 20h. Só não mistura com as coisas da faculdade.",
    });
    expect(next.status).toBe(201);
    await advanceRun(s.env, s.user.id, next.json.run.id);
    expect((await loadRun(s.env, s.user.id, next.json.run.id))?.checkpoint.authorization).toBe("organize");
  });
  it("answers a status follow-up from the completed receipt without another inference", async () => {
    const ai = vi.fn(async () =>
      tool("finish", { message: "A tarefa foi salva.", completed: [], pending: [], question: false }),
    );
    const s = await setup(ai);
    await s.advance();
    const r = await s.load();
    const next = await h.request(s.user.token, "POST", "/api/assistant/runs", {
      conversation_id: r.row.conversation_id,
      request_id: crypto.randomUUID(),
      message: "Você terminou?",
    });
    expect(next.status).toBe(201);
    expect(next.json.run.status).toBe("completed");
    expect(next.json.run.message).toBe("A tarefa foi salva.");
    expect(next.json.run.effects).toEqual([]);
    expect(ai).toHaveBeenCalledTimes(1);
  });
  it("verifies every receipt when successive changes affect the same resource", async () => {
    const s = await setup(
      async () => tool("finish", { message: "Tudo organizado.", completed: ["area"], pending: [], question: false }),
      "organize",
    );
    const r = await s.load(),
      id = crypto.randomUUID();
    let version = 0;
    for (let i = 0; i < 3; i++) {
      const name = i ? "organization_category_update" : "organization_category_create",
        effectId = crypto.randomUUID();
      const receipt = (await capability(name)!.execute(
        {
          type: i ? "category.update" : "category.create",
          id,
          base_version: i ? version : null,
          data: { name: "Assunto sintético " + i },
        },
        { env: s.env, userId: s.user.id, effectId, timezone: "UTC" },
      )) as { status: string; version: number };
      expect(receipt.status).toBe("applied");
      version = receipt.version;
      r.checkpoint.effects.push({ id: effectId, capability: name, resource: receipt, origin: "assistant" });
    }
    r.checkpoint.steps = [{ id: "area", description: "Organizar assunto", status: "pending" }];
    await saveRun(s.env, r.row, r.checkpoint, "running");
    await s.advance();
    const current = await s.load();
    expect(current.row.status).toBe("completed");
    expect(current.checkpoint.verified_effects).toHaveLength(3);
    expect(current.checkpoint.pending).toEqual([]);
  });
  it("removes a Studies activity without the model supplying its version", async () => {
    const s = await setup(
      async () => tool("finish", { message: "ok", completed: [], pending: [], question: false }),
      "organize",
    );
    const ctx = () => ({ env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" });
    const source = (await capability("create_source")!.execute(
      { type: "planner", title: "Período sintético", category_ids: [] },
      ctx(),
    )) as { ok: boolean; data: { source_id: string } };
    expect(source.ok).toBe(true);
    const source_id = source.data.source_id,
      id = crypto.randomUUID();
    const created = (await capability("academic_item_create")!.execute(
      {
        type: "item.create",
        id,
        source_id,
        base_version: null,
        data: { title: "Atividade sintética", payload: { date: "2026-11-02" } },
      },
      ctx(),
    )) as { status: string };
    expect(created.status).toBe("applied");
    const removed = (await capability("academic_item_delete")!.execute(
      { type: "item.delete", id, source_id },
      ctx(),
    )) as { status: string };
    expect(removed.status).toBe("applied");
    expect(await h.db.prepare("SELECT id FROM source_items WHERE id=?1").bind(id).first()).toBeNull();
    expect(
      await capability("academic_item_delete")!.execute({ type: "item.delete", id, source_id }, ctx()),
    ).toMatchObject({ ok: false, error: "not_found" });
  });
  it("edits and removes a Rhythm practice without the model supplying its version", async () => {
    const s = await setup(
      async () => tool("finish", { message: "ok", completed: [], pending: [], question: false }),
      "organize",
    );
    const ctx = () => ({ env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" });
    const source = await h.request(s.user.token, "POST", "/api/sources", {
      type: "rhythm",
      title: "Ritmo",
      config: {},
    });
    const source_id = (source.json.source?.id ??
        (await h.request(s.user.token, "GET", "/api/sources")).json.sources.find((x: any) => x.type === "rhythm")
          .id) as string,
      id = crypto.randomUUID();
    expect(
      await capability("rhythm_item_create")!.execute(
        { type: "item.create", id, source_id, base_version: null, data: { title: "Prática sintética" } },
        ctx(),
      ),
    ).toMatchObject({ status: "applied" });
    expect(
      await capability("rhythm_item_update")!.execute(
        { type: "item.update", id, source_id, data: { title: "Prática renomeada" } },
        ctx(),
      ),
    ).toMatchObject({ status: "applied" });
    expect(
      await capability("rhythm_item_delete")!.execute({ type: "item.delete", id, source_id }, ctx()),
    ).toMatchObject({ status: "applied" });
  });
  it("keeps applying a confirmed batch when one item can no longer be changed", async () => {
    const s = await setup(
      async () => tool("finish", { message: "ok", completed: [], pending: [], question: false }),
      "organize",
    );
    const ctx = () => ({ env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" });
    const source = (await capability("create_source")!.execute(
      { type: "planner", title: "Período sintético", category_ids: [] },
      ctx(),
    )) as { data: { source_id: string } };
    const source_id = source.data.source_id,
      id = crypto.randomUUID();
    await capability("academic_item_create")!.execute(
      { type: "item.create", id, source_id, base_version: null, data: { title: "Atividade sintética" } },
      ctx(),
    );
    const r = await s.load(),
      batchId = crypto.randomUUID();
    r.checkpoint.discovered = ["academic_item_delete"];
    r.checkpoint.awaiting = {
      name: "batch",
      id: batchId,
      args: {
        operations: [
          {
            name: "academic_item_delete",
            arguments: { type: "item.delete", id: crypto.randomUUID(), source_id: crypto.randomUUID() },
            effect_id: crypto.randomUUID(),
          },
          {
            name: "academic_item_delete",
            arguments: { type: "item.delete", id, source_id },
            effect_id: crypto.randomUUID(),
          },
        ],
      },
    };
    r.checkpoint.confirmed_effects = [batchId];
    await saveRun(s.env, r.row, r.checkpoint, "running");
    await s.advance();
    const current = await s.load();
    expect(current.checkpoint.pause_reason).toBeUndefined();
    expect(JSON.parse(current.checkpoint.messages.find((m) => m.tool_call_id === batchId)!.content)).toMatchObject({
      applied: 1,
      failed: 1,
    });
    expect(await h.db.prepare("SELECT id FROM source_items WHERE id=?1").bind(id).first()).toBeNull();
  });
  it("never reports a change as done when every write of the turn failed", async () => {
    const script = [
      [
        "authorize_goal",
        {
          intent: "organize",
          user_quote: "preciso muito que faça",
          steps: [{ id: "x", description: "Apagar a tarefa" }],
        },
      ],
      ["academic_item_delete", { type: "item.delete", id: crypto.randomUUID(), source_id: crypto.randomUUID() }],
      ["finish", { message: "Apaguei.", completed: ["x"], pending: [], question: false }],
      ["finish", { message: "Apaguei.", completed: ["x"], pending: [], question: false }],
    ];
    let index = 0;
    const s = await setup(
      async () => tool(...(script[index++] as [string, unknown])),
      "auto",
      "você não tá fazendo a limpeza. preciso muito que faça.",
    );
    for (let i = 0; i < script.length; i++) await s.advance();
    const r = await s.load();
    expect(r.checkpoint.authorization).toBe("organize");
    expect(r.checkpoint.steps[0].status).toBe("pending");
    expect(r.row.status).toBe("paused");
    expect(r.checkpoint.message).toContain("Nenhuma alteração foi aplicada");
  });
  it("asks for the revised plan before a confirmation question, so a yes can approve it", async () => {
    const s = await setup(
      async () => tool("finish", { message: "Confirma que devo apagar?", completed: [], pending: [], question: true }),
      "organize",
    );
    const r = await s.load();
    r.checkpoint.plan_revision_required = true;
    await saveRun(s.env, r.row, r.checkpoint, "running");
    await s.advance();
    const reminded = await s.load();
    expect(reminded.row.status).toBe("running");
    expect(reminded.checkpoint.messages.at(-1)?.content).toContain("plan_before_question");
    await s.advance();
    expect((await s.load()).row.status).toBe("waiting");
  });
  it.each([true, false])(
    "finishes a read-only answer without manufacturing a pending plan (tool=%s)",
    async (useTool) => {
      const message = "Você tem tempo livre na quarta.";
      const s = await setup(
        async () =>
          useTool
            ? tool("finish", { message, completed: [], pending: [], question: false })
            : { choices: [{ message: { content: message } }] },
        "analyze",
      );
      await s.advance();
      const r = await s.load();
      expect(r.row.status).toBe("completed");
      expect(r.checkpoint.pending).toEqual([]);
    },
  );
  it("keeps transient overload recoverable in the background with a bounded retry count", async () => {
    const s = await setup(async () => {
      const e = new Error("3040 capacity");
      e.name = "AiError";
      throw e;
    });
    // Retry delay belongs to Workflow, so direct advances need no timer or open browser.
    expect(await s.advance()).toBe("retrying");
    expect((await s.load()).row.status).toBe("running");
    for (let retry = 2; retry < 6; retry++) expect(await s.advance()).toBe("retrying");
    expect(await s.advance()).toBe("paused");
    expect((await s.load()).checkpoint.pause_reason).toBe("provider_busy");
  });
});

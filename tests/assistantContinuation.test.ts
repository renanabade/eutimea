import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import type { Env } from "../worker/env";
import { advanceRun } from "../worker/assistant/runtime";
import { loadRun, saveRun } from "../worker/assistant/store";
import { visibleRunTurns } from "../src/features/assistant/durableAssistantContract";

let h: Harness;
afterEach(async () => {
  await h?.dispose();
});
type Reply = [string, unknown, string?] | string;
// Only the external inference is scripted. Routes, authorization, checkpoints and writes are real.
async function scenario(replies: Reply[], authorization: "auto" | "analyze" | "organize" = "auto") {
  let index = 0;
  const ai = {
    run: async () => {
      const reply = replies[index++];
      if (reply === undefined) throw new Error("unexpected_inference");
      return {
        choices: [
          {
            message:
              typeof reply === "string"
                ? { content: reply }
                : {
                    content: reply[2] ?? "",
                    tool_calls: [{ function: { name: reply[0], arguments: JSON.stringify(reply[1]) } }],
                  },
          },
        ],
      };
    },
  };
  h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), user.id)
    .run();
  const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
  const started = await h.request(user.token, "POST", "/api/assistant/runs", {
    conversation_id: conversation.json.conversation.id,
    request_id: crypto.randomUUID(),
    message: "Analise o cronograma sintético",
    authorization,
  });
  expect(started.status).toBe(201);
  const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
  const id = started.json.run.id as string;
  return {
    user,
    env,
    id,
    advance: async (count = 1) => {
      for (let i = 0; i < count; i++) await advanceRun(env, user.id, id);
    },
    load: async () => (await loadRun(env, user.id, id))!,
    resume: async (answer: string) => {
      const run = (await loadRun(env, user.id, id))!;
      return h.request(user.token, "POST", `/api/assistant/runs/${id}/resume`, {
        answer,
        message_id: crypto.randomUUID(),
        expected_revision: run.row.revision,
      });
    },
  };
}
const authorize = (intent: "analyze" | "organize", user_quote: string): Reply => [
  "authorize_goal",
  { intent, user_quote },
];
const plan = (...steps: { id: string; description: string }[]): Reply => ["plan", { steps }];
const question = (message: string, completed: string[] = []): Reply => [
  "finish",
  { message, completed, pending: [], question: true },
];
const oldStep = { id: "old", description: "Criar um plano e vinculá-lo a uma Área" };
const newStep = { id: "fill", description: "Preencher a grade escolhida, sem vínculo com Área" };
const slots = [{ label: "Tópico sintético A", weekday: "monday", start: "09:00", end: "10:00" }];

describe("durable assistant continuation", () => {
  it("reconciles a corrected destination before accepting sim and writes only to that existing grade", async () => {
    const oldId = crypto.randomUUID(),
      targetId = crypto.randomUUID();
    const s = await scenario([
      authorize("analyze", "Analise"),
      plan({ id: "read", description: "Ler recursos existentes" }, oldStep),
      question("Posso criar um plano?", ["read"]),
      authorize("organize", "Preencha a grade escolhida"),
      ["discover", { names: ["upsert_timetable_slots"] }],
      ["upsert_timetable_slots", { source_id: oldId, slots }],
      plan(newStep),
      question("Posso preencher a grade escolhida sem vínculo?"),
      authorize("organize", "sim"),
      ["upsert_timetable_slots", { source_id: targetId, slots }],
      ["finish", { message: "Grade preenchida e conferida.", completed: ["fill"], pending: [], question: false }],
    ]);
    for (const [id, title] of [
      [oldId, "Plano sintético antigo"],
      [targetId, "Grade sintética escolhida"],
    ]) {
      await h.db
        .prepare("INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'timetable',?3,'{}',0)")
        .bind(id, s.user.id, title)
        .run();
    }
    await s.advance(3);
    expect((await s.resume("Preencha a grade escolhida; não crie plano nem vínculo")).status).toBe(200);
    await s.advance(3);
    const staleAttempt = await s.load();
    expect(JSON.parse(staleAttempt.checkpoint.messages.at(-1)!.content).error).toBe("revise_plan_first");
    expect(staleAttempt.checkpoint.effects).toHaveLength(0);
    await s.advance(2);
    const revised = await s.load();
    expect(revised.checkpoint.steps).toEqual([
      { ...newStep, status: "pending" },
      { id: "read", description: "Ler recursos existentes", status: "done" },
    ]);
    expect(revised.checkpoint.pending_prompt?.proposal).toBe("Preencher a grade escolhida, sem vínculo com Área");
    expect((await s.resume("sim")).status).toBe(200);
    await s.advance(2);
    // Filling an existing grade goes through the card; a typed confirmation answers it.
    expect((await s.load()).checkpoint.pause_reason).toBe("confirmation_required");
    expect((await s.resume("confirmo")).status).toBe(200);
    await s.advance(2);
    const result = await s.load();
    expect(result.row.status).toBe("completed");
    expect(result.checkpoint.effects).toHaveLength(1);
    const read = await h.request(s.user.token, "GET", "/api/sources?include_retired=1");
    expect(read.status).toBe(200);
    const target = read.json.sources.find((source: { id: string }) => source.id === targetId);
    const old = read.json.sources.find((source: { id: string }) => source.id === oldId);
    expect(target.config.timetable).toMatchObject([
      { label: "Tópico sintético A", weekday: 1, start: "09:00", end: "10:00" },
    ]);
    expect(old.config.timetable ?? []).toEqual([]);
    expect(await h.db.prepare("SELECT COUNT(*) n FROM sources WHERE user_id=?1").bind(s.user.id).first("n")).toBe(2);
    expect(
      await h.db.prepare("SELECT COUNT(*) n FROM source_categories WHERE source_id=?1").bind(targetId).first("n"),
    ).toBe(0);
    expect(result.checkpoint.steps.every((step) => step.status === "done")).toBe(true);
  });

  it("preserves completed steps and receipts while discarding only superseded pending work", async () => {
    const s = await scenario([["plan", { steps: [newStep], replace_pending: true }]], "organize");
    const before = await s.load();
    before.checkpoint.steps = [
      { id: "done", description: "Trabalho já feito", status: "done" },
      { ...oldStep, status: "pending" },
    ];
    const effect = {
      id: crypto.randomUUID(),
      capability: "create_source",
      resource: { source_id: crypto.randomUUID() },
      origin: "assistant" as const,
    };
    before.checkpoint.effects = [effect];
    await saveRun(s.env, before.row, before.checkpoint, "running");
    await s.advance();
    const after = await s.load();
    expect(after.checkpoint.steps.map((x) => x.id)).toEqual(["fill", "done"]);
    expect(after.checkpoint.effects).toEqual([effect]);
    expect(after.checkpoint.steps.find((x) => x.id === "done")?.status).toBe("done");
  });

  it("does not reuse completed evidence for a different step description", async () => {
    const s = await scenario([plan({ id: "done", description: "Outra ação ainda não feita" })], "organize");
    const before = await s.load();
    before.checkpoint.steps = [{ id: "done", description: "Trabalho já feito", status: "done" }];
    await saveRun(s.env, before.row, before.checkpoint, "running");
    await s.advance();
    const after = await s.load();
    expect(after.checkpoint.steps).toEqual([{ id: "done", description: "Trabalho já feito", status: "done" }]);
    expect(JSON.parse(after.checkpoint.messages.at(-1)!.content).error).toBe("completed_step_changed");
  });

  it("records a textual follow-up as a visible turn with the proposal needed for a short confirmation", async () => {
    const s = await scenario([
      authorize("analyze", "Analise"),
      plan(newStep),
      "Posso preencher a grade escolhida?",
      authorize("organize", "sim"),
    ]);
    await s.advance(3);
    const waiting = await s.load();
    expect(waiting.checkpoint.pending_prompt).toMatchObject({
      question: "Posso preencher a grade escolhida?",
      proposal: "Preencher a grade escolhida, sem vínculo com Área",
    });
    const publicResult = await h.request(s.user.token, "GET", `/api/assistant/runs/${s.id}`);
    expect(visibleRunTurns(publicResult.json.run).at(-1)?.content).toBe("Posso preencher a grade escolhida?");
    await s.resume("sim");
    await s.advance();
    expect((await s.load()).checkpoint.authorization).toBe("organize");
  });

  it.each(["não", "talvez", "só analise", "não preencha", "do not fill"])(
    "does not authorize a non-affirmative response: %s",
    async (answer) => {
      const s = await scenario([
        authorize("analyze", "Analise"),
        plan(newStep),
        question("Posso preencher a grade?"),
        authorize("organize", answer),
      ]);
      await s.advance(3);
      await s.resume(answer);
      await s.advance();
      const result = await s.load();
      expect(result.checkpoint.authorization).not.toBe("organize");
      expect(result.checkpoint.effects).toHaveLength(0);
    },
  );

  it("requires current proposal context for a standalone short affirmation", async () => {
    const s = await scenario([authorize("organize", "sim")]);
    const before = await s.load();
    before.checkpoint.authorization_turn = "sim";
    before.checkpoint.turns = [{ id: crypto.randomUUID(), role: "user", content: "sim" }];
    await saveRun(s.env, before.row, before.checkpoint, "running");
    await s.advance();
    expect((await s.load()).checkpoint.authorization).toBe("auto");
  });

  it("rejects confirmation context from another turn", async () => {
    const s = await scenario([authorize("organize", "sim")]);
    const before = await s.load();
    before.checkpoint.authorization_turn = "sim";
    before.checkpoint.steps = [{ ...newStep, status: "pending" }];
    before.checkpoint.turns = [{ id: crypto.randomUUID(), role: "user", content: "sim" }];
    before.checkpoint.response_context = {
      prompt_id: crypto.randomUUID(),
      question: "Posso preencher?",
      proposal: newStep.description,
      prompt_revision: 1,
      answer_id: crypto.randomUUID(),
    };
    await saveRun(s.env, before.row, before.checkpoint, "running");
    await s.advance();
    expect((await s.load()).checkpoint.authorization).toBe("auto");
  });

  it("keeps explicit analysis read-only even after sim and a attempted write", async () => {
    const targetId = crypto.randomUUID();
    const s = await scenario(
      [
        plan(newStep),
        question("Posso preencher a grade?"),
        authorize("organize", "sim"),
        ["discover", { names: ["upsert_timetable_slots"] }],
        ["upsert_timetable_slots", { source_id: targetId, slots }],
      ],
      "analyze",
    );
    await s.advance(2);
    await s.resume("sim");
    await s.advance(3);
    const result = await s.load();
    expect(result.checkpoint.authorization).toBe("analyze");
    expect(JSON.parse(result.checkpoint.messages.at(-1)!.content).error).toBe("analysis_only");
    expect(result.checkpoint.effects).toHaveLength(0);
    const publicResult = await h.request(s.user.token, "GET", `/api/assistant/runs/${s.id}`);
    expect(publicResult.json.run.authorization).toBe("analyze");
  });

  it.each([
    ["Não, coloque na grade do Calendário", "Não, coloque na grade do Calendário", "organize"],
    ["Não, coloque na grade do Calendário que já existe", "coloque na grade do Calendário que já existe", "organize"],
    ["Não quero que você crie nada, só me explique", "crie", "auto"],
    ["I don't want you to create anything yet", "create anything", "auto"],
    ["Coloque no Calendário", "Co", "auto"],
  ])("reads the quoted clause with its negation: %s", async (turn, quote, expected) => {
    const s = await scenario([
      authorize("analyze", "Analise"),
      plan(newStep),
      question("Onde devo colocar?"),
      authorize("organize", quote),
    ]);
    await s.advance(3);
    await s.resume(turn);
    await s.advance();
    expect((await s.load()).checkpoint.authorization).toBe(expected);
  });

  it("does not accept a confirmation for an outdated plan", async () => {
    const s = await scenario([
      authorize("analyze", "Analise"),
      plan(oldStep),
      question("Posso criar um plano?"),
      plan(newStep),
      authorize("organize", "sim"),
    ]);
    await s.advance(3);
    await s.resume("sim");
    await s.advance(2);
    expect((await s.load()).checkpoint.authorization).toBe("auto");
  });
  it("does not interpret a textual report as an execution question", async () => {
    const s = await scenario([
      authorize("analyze", "Analise"),
      plan(newStep),
      "A proposta está pronta para revisão.",
      authorize("organize", "sim"),
    ]);
    await s.advance(3);
    await s.resume("sim");
    await s.advance();
    expect((await s.load()).checkpoint.authorization).toBe("auto");
  });

  it("confirms the pending removal when the person types confirmo instead of using the button", async () => {
    const targetId = crypto.randomUUID();
    const s = await scenario([
      authorize("analyze", "Analise"),
      plan({ id: "delete", description: "Remover um horário da grade sintética" }),
      question("Posso remover esse horário?"),
      authorize("organize", "sim"),
      ["discover", { names: ["remove_timetable_slot"] }],
      [
        "remove_timetable_slot",
        { source_id: targetId, slot_id: "slot-sintetico" },
        "Vou remover o horário escolhido da grade sintética.",
      ],
    ]);
    await h.db
      .prepare(
        "INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'timetable','Grade descartável','{}',0)",
      )
      .bind(targetId, s.user.id)
      .run();
    await s.advance(3);
    await s.resume("sim");
    await s.advance(3);
    const waiting = await s.load();
    expect(waiting.row.status).toBe("waiting");
    expect(waiting.checkpoint.pause_reason).toBe("confirmation_required");
    expect(waiting.checkpoint.effects).toHaveLength(0);
    expect(await h.db.prepare("SELECT id FROM sources WHERE id=?1").bind(targetId).first("id")).toBe(targetId);
    expect(
      (
        await h.request(s.user.token, "POST", `/api/assistant/runs/${s.id}/confirm`, {
          effect_id: crypto.randomUUID(),
          approve: true,
        })
      ).status,
    ).toBe(409);
    expect((await s.resume("confirmo")).status).toBe(200);
    const resumed = await s.load();
    expect(resumed.row.status).toBe("queued");
    expect(resumed.checkpoint.pause_reason).toBeUndefined();
    expect(resumed.checkpoint.confirmed_effects).toContain(waiting.checkpoint.awaiting!.id);
  });

  it("reads any other reply to a pending removal as a correction that removes nothing", async () => {
    const targetId = crypto.randomUUID();
    const s = await scenario([
      authorize("analyze", "Analise"),
      plan({ id: "delete", description: "Remover um horário da grade sintética" }),
      question("Posso remover esse horário?"),
      authorize("organize", "sim"),
      ["discover", { names: ["remove_timetable_slot"] }],
      [
        "remove_timetable_slot",
        { source_id: targetId, slot_id: "slot-sintetico" },
        "Vou remover o horário escolhido da grade sintética.",
      ],
    ]);
    await h.db
      .prepare(
        "INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'timetable','Grade descartável','{}',0)",
      )
      .bind(targetId, s.user.id)
      .run();
    await s.advance(3);
    await s.resume("sim");
    await s.advance(3);
    const waiting = await s.load();
    expect(waiting.checkpoint.pause_reason).toBe("confirmation_required");
    expect((await s.resume("Na verdade, deixe esse horário")).status).toBe(200);
    const resumed = await s.load();
    expect(resumed.checkpoint.awaiting).toBeUndefined();
    expect(resumed.checkpoint.confirmed_effects ?? []).not.toContain(waiting.checkpoint.awaiting!.id);
    expect(resumed.checkpoint.plan_revision_required).toBe(true);
    expect(
      resumed.checkpoint.messages.some(
        (message) =>
          message.tool_call_id === waiting.checkpoint.awaiting!.id && message.content.includes("user_declined"),
      ),
    ).toBe(true);
    expect((await h.request(s.user.token, "GET", `/api/assistant/runs/${s.id}`)).json.run.confirmation).toBeUndefined();
  });

  it("does not mutate another account's explicitly identified grade", async () => {
    const targetId = crypto.randomUUID();
    const s = await scenario(
      [
        plan(newStep),
        ["discover", { names: ["upsert_timetable_slots"] }],
        ["upsert_timetable_slots", { source_id: targetId, slots }],
      ],
      "organize",
    );
    const other = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), other.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'timetable','Grade de outra conta sintética','{}',0)",
      )
      .bind(targetId, other.id)
      .run();
    expect((await h.request(other.token, "POST", `/api/assistant/runs/${s.id}/resume`, { answer: "sim" })).status).toBe(
      404,
    );
    await s.advance(3);
    expect((await s.load()).checkpoint.effects).toHaveLength(0);
    const read = await h.request(other.token, "GET", "/api/sources?include_retired=1");
    expect(read.status).toBe(200);
    const target = read.json.sources.find((source: { id: string }) => source.id === targetId);
    expect(target.config.timetable ?? []).toEqual([]);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { makeHarness as makeBaseHarness, type Harness } from "./helpers/worker";
import type { Env } from "../worker/env";
import { capability } from "../worker/assistant/catalog";
import { ASSISTANT_RUN_MODELS, advanceRun } from "../worker/assistant/runtime";
import { loadRun, saveRun } from "../worker/assistant/store";
import { createSourceCommand } from "../worker/sources/commands";
import { createStudySchedule } from "../worker/sources/study";

let h: Harness;
async function makeHarness(...args: Parameters<typeof makeBaseHarness>) {
  const harness = await makeBaseHarness(...args);
  const createUser = harness.createUser;
  harness.createUser = async (...userArgs: Parameters<typeof createUser>) => {
    const user = await createUser(...userArgs);
    await harness.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), user.id)
      .run();
    return user;
  };
  return harness;
}
afterEach(async () => {
  await h?.dispose();
});
const finish = (message: string, question = false) => ({
  choices: [
    {
      message: {
        tool_calls: [
          {
            function: { name: "finish", arguments: JSON.stringify({ message, completed: [], pending: [], question }) },
          },
        ],
      },
    },
  ],
});

describe("assistant run recovery", () => {
  it("pays the full model's timeout once per request and then stays on the fast model", async () => {
    const models: string[] = [];
    const ai = {
      run: async (model: string) => {
        models.push(model);
        if (model === ASSISTANT_RUN_MODELS.deep.id)
          throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
        return finish("Qual semana você quer analisar?", true);
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analise minha rotina e compare as alternativas",
      authorization: "analyze",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("waiting");
    expect(models).toEqual([ASSISTANT_RUN_MODELS.deep.id, ASSISTANT_RUN_MODELS.fast.id]);
    expect(
      Date.parse((await loadRun(env, user.id, started.json.run.id))!.checkpoint.deep_disabled_until!),
    ).toBeGreaterThan(Date.now());
    // A broad follow-up would normally go to the full model; after its timeout it does not.
    expect(
      (
        await h.request(user.token, "POST", `/api/assistant/runs/${started.json.run.id}/resume`, {
          answer: "Analise e compare as duas últimas semanas",
        })
      ).status,
    ).toBe(200);
    await advanceRun(env, user.id, started.json.run.id);
    expect(models).toEqual([ASSISTANT_RUN_MODELS.deep.id, ASSISTANT_RUN_MODELS.fast.id, ASSISTANT_RUN_MODELS.fast.id]);
  });

  it("offers a retry for a run that stopped writing and lets a new generation replace the stuck one", async () => {
    h = await makeHarness({ ASSISTANT_V2: "1", AI: { run: async () => finish("Pronto.") } });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analyze this goal",
      authorization: "analyze",
    });
    const id = started.json.run.id as string;
    const env = { DB: h.db, APP_ENV: "test" } as Env;
    const run = (await loadRun(env, user.id, id))!;
    await saveRun(env, run.row, run.checkpoint, "running");
    const fresh = await h.request(user.token, "GET", `/api/assistant/runs/${id}`);
    expect(fresh.json.run.stalled).toBeUndefined();
    expect((await h.request(user.token, "POST", `/api/assistant/runs/${id}/retry`, {})).status).toBe(409);
    // A platform-retried Workflow step left the run "running" for minutes with nothing to press.
    await h.db
      .prepare("UPDATE assistant_runs SET updated_at=?1 WHERE id=?2")
      .bind(new Date(Date.now() - 3 * 60_000).toISOString(), id)
      .run();
    const stuck = await h.request(user.token, "GET", `/api/assistant/runs/${id}`);
    expect(stuck.json.run).toMatchObject({ status: "running", stalled: true });
    const generation = (await loadRun(env, user.id, id))!.row.generation;
    const retried = await h.request(user.token, "POST", `/api/assistant/runs/${id}/retry`, {});
    expect(retried.status).toBe(200);
    expect(retried.json.run.status).toBe("queued");
    expect(retried.json.run.stalled).toBeUndefined();
    expect((await loadRun(env, user.id, id))!.row.generation).toBeGreaterThan(generation);
    expect(await advanceRun(env, user.id, id, generation)).toBe("superseded");
  });

  it("answers the waiting run when confirmo arrives as a new message", async () => {
    const calls = [
      ["authorize_goal", { intent: "analyze", user_quote: "limpe" }],
      ["plan", { steps: [{ id: "clean", description: "Remover as atividades da Faculdade" }] }],
      ["finish", { message: "Posso apagar as atividades da Faculdade?", completed: [], pending: [], question: true }],
    ] as const;
    let index = 0;
    const ai = {
      run: async () => {
        const [name, args] = calls[index++]!;
        return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "limpe a Faculdade",
      authorization: "auto",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < calls.length; i++) await advanceRun(env, user.id, started.json.run.id);
    const waiting = (await loadRun(env, user.id, started.json.run.id))!;
    expect(waiting.row.status).toBe("waiting");
    const body = {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "confirmo",
      authorization: "auto",
    };
    const affirmed = await h.request(user.token, "POST", "/api/assistant/runs", body);
    expect(affirmed.status).toBe(200);
    expect(affirmed.json.run.id).toBe(started.json.run.id);
    const resumed = (await loadRun(env, user.id, started.json.run.id))!;
    expect(resumed.checkpoint.response_context).toMatchObject({
      question: waiting.checkpoint.pending_prompt!.question,
      proposal: "Remover as atividades da Faculdade",
      answer_id: body.request_id,
    });
    // A retried send is the same answer, not a second run.
    expect((await h.request(user.token, "POST", "/api/assistant/runs", body)).json.run.id).toBe(started.json.run.id);
    expect(await h.db.prepare("SELECT COUNT(*) n FROM assistant_runs WHERE user_id=?1").bind(user.id).first("n")).toBe(
      1,
    );
  });

  it("returns Studies item versions and keeps a request's writes in the Studies source the person named", async () => {
    h = await makeHarness({ ASSISTANT_V2: "1" });
    const user = await h.createUser();
    const env = { DB: h.db, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    const named = await createSourceCommand(env, user.id, { type: "planner", title: "2026.2" });
    const other = await createSourceCommand(env, user.id, { type: "planner", title: "Faculdade" });
    if (!named.ok || !other.ok) throw new Error("setup");
    await createStudySchedule(env, user.id, crypto.randomUUID(), {
      source_id: named.sourceId,
      items: [{ title: "Cálculo", date: "2026-10-01", duration_minutes: 60, discipline: "MAT" }],
    });
    const plan = (await capability("get_study_plan")!.execute(
      { source_id: named.sourceId },
      { env, userId: user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
    )) as { data: { items: { version: number | null }[] } };
    expect(plan.data.items.map((item) => typeof item.version)).toEqual(["number"]);

    const ai = {
      run: async () => ({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  function: {
                    name: "study_schedule",
                    arguments: JSON.stringify({
                      source_id: other.sourceId,
                      items: [{ title: "Aula", date: "2026-10-10", duration_minutes: 60 }],
                    }),
                  },
                },
              ],
            },
          },
        ],
      }),
    };
    const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "registre no 2026.2 estas atividades",
      authorization: "organize",
    });
    const runEnv = { ...env, AI: ai } as Env;
    const run = (await loadRun(runEnv, user.id, started.json.run.id))!;
    run.checkpoint.steps = [{ id: "write", description: "Registrar no 2026.2", status: "pending" }];
    run.checkpoint.discovered = ["study_schedule"];
    await saveRun(runEnv, run.row, run.checkpoint, "running");
    await advanceRun(runEnv, user.id, started.json.run.id);
    const after = (await loadRun(runEnv, user.id, started.json.run.id))!;
    expect(after.checkpoint.destination_source_id).toBe(named.sourceId);
    const tool = after.checkpoint.messages.findLast(
      (message) => message.role === "tool" && message.name === "study_schedule",
    );
    expect(JSON.parse(tool!.content)).toMatchObject({ error: "destination_locked", source_id: named.sourceId });
    expect(
      await h.db.prepare("SELECT COUNT(*) n FROM source_items WHERE source_id=?1").bind(other.sourceId).first("n"),
    ).toBe(0);
  });
});

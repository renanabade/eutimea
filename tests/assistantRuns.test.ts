import { afterEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness as makeBaseHarness, type Harness } from "./helpers/worker";
import { reserveBudget, settleBudget } from "../worker/assistant/budget";
import type { Env } from "../worker/env";
import { loadRun, saveRun } from "../worker/assistant/store";
import {
  ASSISTANT_RUN_MODELS,
  advanceRun,
  compactAssistantMessage,
  runModelFor,
  usageNeurons,
} from "../worker/assistant/runtime";
import { capability } from "../worker/assistant/catalog";
import { createStudySchedule, createStudySeries, replanStudies } from "../worker/sources/study";
import { createSourceCommand, updateSourceCommand } from "../worker/sources/commands";
import { sourceKey } from "../shared/keys";
import { runAssistantUserIntentPreflight } from "../worker/lib/assistant";
let h: Harness;
// These runtime scenarios exercise the subscriber beta; access denial lives in assistantBilling.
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
describe("durable assistant contracts", () => {
  it("executes the production run path, saves generated content and verifies it", async () => {
    const areaId = crypto.randomUUID();
    let index = 0;
    const calls = [
      ["discover", { names: ["organization_category_create"] }],
      ["plan", { steps: [{ id: "area", description: "Organize the synthetic goal" }] }],
      [
        "organization_category_create",
        { type: "category.create", id: areaId, base_version: null, data: { name: "Generated project" } },
      ],
      ["verify", null],
      ["finish", { message: "Organized.", completed: ["area"], pending: [], question: false }],
    ] as const;
    const ai = {
      run: async (
        _model: string,
        input: {
          messages: { role: string; name?: string; content: string }[];
          tools: { function: { name: string } }[];
        },
      ) => {
        if (index === 0) expect(input.tools.map((tool) => tool.function.name)).not.toContain("authorize_goal");
        if (index === 1) {
          const discovery = input.messages.findLast(
            (message) => message.role === "tool" && message.name === "discover",
          );
          expect(JSON.parse(discovery!.content)[0]).not.toHaveProperty("parameters");
        }
        const [name, args] = calls[index++]!;
        const ids = args ?? {
          effect_ids: JSON.parse(
            input.messages
              .find((message) => message.content.includes("Unverified effect IDs: "))!
              .content.split("Unverified effect IDs: ")[1]!,
          ).map((x: { id: string }) => x.id),
        };
        return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(ids) } }] } }] };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Organize this goal",
      authorization: "organize",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < calls.length; i++) await advanceRun(env, user.id, started.json.run.id);
    const result = await h.request(user.token, "GET", "/api/assistant/runs/" + started.json.run.id);
    expect(result.json.run.status).toBe("completed");
    expect(result.json.run.effects).toHaveLength(1);
    expect(await h.db.prepare("SELECT name FROM categories WHERE id=?1").bind(areaId).first("name")).toBe(
      "Generated project",
    );
  });
  it("returns invalid control arguments to the model instead of interrupting the run", async () => {
    // Reproduced defect: verifying 41 effects exceeded the verify schema and paused a finished run.
    let index = 0,
      feedback = "";
    const ai = {
      run: async (_model: string, input: { messages: { role: string; name?: string; content: string }[] }) => {
        if (index++ === 0)
          return {
            choices: [
              { message: { tool_calls: [{ function: { name: "plan", arguments: JSON.stringify({ steps: [] }) } }] } },
            ],
          };
        feedback =
          input.messages.findLast((message) => message.role === "tool" && message.name === "plan")?.content ?? "";
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "finish",
                      arguments: JSON.stringify({ message: "Done.", completed: [], pending: [], question: false }),
                    },
                  },
                ],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analyze this goal",
      authorization: "analyze",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("running");
    await advanceRun(env, user.id, started.json.run.id);
    expect(JSON.parse(feedback)).toMatchObject({ ok: false, error: "invalid_arguments" });
    const result = await h.request(user.token, "GET", "/api/assistant/runs/" + started.json.run.id);
    expect(result.json.run.pause_reason).not.toBe("execution_interrupted");
  });
  it("verifies every write in a source larger than one sync page", async () => {
    // Reproduced defect: items past the first 100 continue through a snapshot cursor, and the
    // verifier stopped there, leaving finished work marked unverified.
    let index = 0;
    const ai = {
      run: async (_model: string, input: { messages: { role: string; content: string }[] }) => {
        const ids = JSON.parse(
          input.messages
            .find((message) => message.content.includes("Unverified effect IDs: "))!
            .content.split("Unverified effect IDs: ")[1]!,
        ).map((x: { id: string }) => x.id);
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function:
                      index++ === 0
                        ? { name: "verify", arguments: JSON.stringify({ effect_ids: ids }) }
                        : {
                            name: "finish",
                            arguments: JSON.stringify({
                              message: "Done.",
                              completed: ["tasks"],
                              pending: [],
                              question: false,
                            }),
                          },
                  },
                ],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const source = await h.request(user.token, "POST", "/api/sources", {
      type: "tasks",
      title: "Synthetic tasks",
      category_ids: [],
    });
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Create many tasks",
      authorization: "organize",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    const run = (await loadRun(env, user.id, started.json.run.id))!;
    for (let i = 0; i < 120; i++) {
      const effectId = crypto.randomUUID();
      const receipt = await capability("tasks_item_create")!.execute(
        {
          type: "item.create",
          id: crypto.randomUUID(),
          source_id: source.json.source.id,
          base_version: null,
          data: { title: "Synthetic " + i, kind: "task" },
        },
        { env, userId: user.id, effectId, timezone: "UTC" },
      );
      run.checkpoint.effects.push({
        id: effectId,
        capability: "tasks_item_create",
        resource: receipt,
        origin: "assistant",
      });
    }
    run.checkpoint.steps = [{ id: "tasks", description: "Create the tasks", status: "pending" }];
    await saveRun(env, run.row, run.checkpoint, "running");
    await advanceRun(env, user.id, started.json.run.id);
    await advanceRun(env, user.id, started.json.run.id);
    const result = await loadRun(env, user.id, started.json.run.id);
    expect(result?.checkpoint.verified_effects).toHaveLength(120);
    expect(result?.row.status).toBe("completed");
  }, 60_000);
  it("asks once before creating many items in one batch and once before removing them", async () => {
    const sourceRef: { id?: string } = {};
    const itemIds = Array.from({ length: 30 }, () => crypto.randomUUID());
    let versions: number[] = [];
    const calls: (() => [string, unknown, string?])[] = [
      () => ["discover", { names: ["tasks_item_create", "tasks_item_delete"] }],
      () => [
        "plan",
        {
          steps: [
            { id: "create", description: "Create the tasks" },
            { id: "remove", description: "Remove them" },
          ],
        },
      ],
      () => [
        "batch",
        {
          operations: itemIds.map((id, i) => ({
            name: "tasks_item_create",
            arguments: {
              type: "item.create",
              id,
              source_id: sourceRef.id,
              base_version: null,
              data: { title: "Synthetic " + i, kind: "task" },
            },
          })),
        },
      ],
      () => [
        "batch",
        {
          operations: itemIds.map((id, i) => ({
            name: "tasks_item_delete",
            arguments: { type: "item.delete", id, source_id: sourceRef.id, base_version: versions[i] },
          })),
        },
        "Remove the 30 synthetic tasks.",
      ],
    ];
    let index = 0;
    const ai = {
      run: async () => {
        const [name, args, content] = calls[index++]!();
        return {
          choices: [
            {
              message: {
                content: content ?? "",
                tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    sourceRef.id = (
      await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Synthetic tasks", category_ids: [] })
    ).json.source.id;
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Create and then remove tasks",
      authorization: "organize",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    const count = () =>
      h.db.prepare("SELECT COUNT(*) n FROM source_items WHERE source_id=?1").bind(sourceRef.id).first<number>("n");
    for (let i = 0; i < 3; i++) await advanceRun(env, user.id, started.json.run.id);
    let run = (await loadRun(env, user.id, started.json.run.id))!;
    // Thirty new items need the card; nothing is created before it.
    expect(run.checkpoint.pause_reason).toBe("confirmation_required");
    expect(
      (await h.request(user.token, "GET", "/api/assistant/runs/" + started.json.run.id)).json.run.confirmation.items,
    ).toHaveLength(30);
    expect(await count()).toBe(0);
    await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/confirm", {
      effect_id: run.checkpoint.awaiting!.id,
      approve: true,
    });
    await advanceRun(env, user.id, started.json.run.id);
    run = (await loadRun(env, user.id, started.json.run.id))!;
    expect(run.checkpoint.effects).toHaveLength(30);
    expect(run.checkpoint.undo_ops).toBeUndefined();
    expect(await count()).toBe(30);
    versions = itemIds.map(
      (id) =>
        (run.checkpoint.effects.find((e) => (e.resource as { id?: string }).id === id)!.resource as { version: number })
          .version,
    );
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("waiting");
    run = (await loadRun(env, user.id, started.json.run.id))!;
    expect(run.checkpoint.pause_reason).toBe("confirmation_required");
    expect(await count()).toBe(30);
    const confirmed = await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/confirm", {
      effect_id: run.checkpoint.awaiting!.id,
      approve: true,
    });
    expect(confirmed.status).toBe(200);
    await advanceRun(env, user.id, started.json.run.id);
    expect(await count()).toBe(0);
  }, 60_000);
  it("returns a rejected read to the model instead of interrupting the run", async () => {
    // Reproduced defect: a stale tasks_read cursor threw invalid_cursor and paused the whole run.
    const calls = [
      ["discover", { names: ["tasks_read"] }],
      ["plan", { steps: [{ id: "read", description: "Read the tasks" }] }],
      ["tasks_read", { after: 999_999, limit: 100 }],
    ];
    let index = 0,
      feedback = "";
    const ai = {
      run: async (_model: string, input: { messages: { role: string; name?: string; content: string }[] }) => {
        if (index === 3)
          feedback = input.messages.findLast((m) => m.role === "tool" && m.name === "tasks_read")?.content ?? "";
        const [name, args] = calls[index++] ?? [
          "finish",
          { message: "Done.", completed: ["read"], pending: [], question: false },
        ];
        return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Read my tasks",
      authorization: "analyze",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < 4; i++) await advanceRun(env, user.id, started.json.run.id);
    expect(JSON.parse(feedback)).toMatchObject({ ok: false });
    expect((await loadRun(env, user.id, started.json.run.id))?.checkpoint.pause_reason).not.toBe(
      "execution_interrupted",
    );
  });
  it("starts useful work immediately even with the old quick acknowledgement flag", async () => {
    const inputs: { model: string; tools?: unknown }[] = [];
    const ai = {
      run: async (model: string, input: { tools?: unknown }) => {
        inputs.push({ model, tools: input.tools });
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "finish",
                      arguments: JSON.stringify({ message: "Done.", completed: [], pending: [], question: false }),
                    },
                  },
                ],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Review my tasks",
      authorization: "analyze",
    });
    const env = {
      DB: h.db,
      AI: ai,
      APP_ENV: "test",
      ASSISTANT_DAILY_NEURONS: "1000000",
      ASSISTANT_QUICK_ACK: "1",
    } as unknown as Env;
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("completed");
    expect(inputs[0]!.model).toBe(ASSISTANT_RUN_MODELS.fast.id);
    expect(inputs[0]!.tools).toBeDefined();
    expect(inputs).toHaveLength(1);
  });
  it("applies older writes inside a confirmed batch", async () => {
    // Reproduced defect: the model batched the older delete_item tool, the batch refused it as
    // not replayable and the run wandered for minutes without removing anything.
    const itemIds: string[] = [];
    const calls: (() => [string, unknown, string?])[] = [
      () => ["discover", { names: ["delete_item"] }],
      () => ["plan", { steps: [{ id: "remove", description: "Remove the tasks" }] }],
      () => [
        "batch",
        {
          summary: "Remove 3 synthetic tasks.",
          operations: itemIds.map((item_id) => ({ name: "delete_item", arguments: { source_id: sourceId, item_id } })),
        },
      ],
    ];
    let index = 0,
      sourceId = "";
    const ai = {
      run: async () => {
        const [name, args] = calls[index++]!();
        return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    sourceId = (
      await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Synthetic tasks", category_ids: [] })
    ).json.source.id;
    for (let i = 0; i < 3; i++)
      itemIds.push(
        (
          await h.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
            title: "Synthetic " + i,
            kind: "task",
            payload: { section: "", tone: "", note: "", date: "", state: "active" },
          })
        ).json.item.id,
      );
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Remove my synthetic tasks",
      authorization: "organize",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < 3; i++) await advanceRun(env, user.id, started.json.run.id);
    const waiting = (await loadRun(env, user.id, started.json.run.id))!;
    expect(waiting.checkpoint.pause_reason).toBe("confirmation_required");
    await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/confirm", {
      effect_id: waiting.checkpoint.awaiting!.id,
      approve: true,
    });
    await advanceRun(env, user.id, started.json.run.id);
    expect((await loadRun(env, user.id, started.json.run.id))!.checkpoint.effects).toHaveLength(3);
    expect(
      await h.db.prepare("SELECT COUNT(*) n FROM source_items WHERE source_id=?1").bind(sourceId).first<number>("n"),
    ).toBe(0);
  });
  it("falls back to the fast model when the full model has no capacity", async () => {
    const models: string[] = [];
    const ai = {
      run: async (model: string) => {
        models.push(model);
        if (model === ASSISTANT_RUN_MODELS.deep.id)
          throw Object.assign(new Error("3040: Capacity temporarily exceeded, please try again."), { name: "AiError" });
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "finish",
                      arguments: JSON.stringify({ message: "Done.", completed: [], pending: [], question: true }),
                    },
                  },
                ],
              },
            },
          ],
        };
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
  });
  it("authorizes, writes and finishes a simple request in a single inference", async () => {
    const sourceRef: { id?: string } = {};
    const inputs: { tools: string[]; affinity?: string }[] = [];
    const ai = {
      run: async (
        _model: string,
        input: { tools: { function: { name: string } }[] },
        options?: { extraHeaders?: Record<string, string> },
      ) => {
        inputs.push({
          tools: input.tools.map((tool) => tool.function.name),
          affinity: options?.extraHeaders?.["x-session-affinity"],
        });
        return {
          choices: [
            {
              message: {
                content: "",
                tool_calls: [
                  {
                    function: {
                      name: "authorize_goal",
                      arguments: JSON.stringify({
                        intent: "organize",
                        user_quote: "Crie a tarefa comprar pilhas",
                        steps: [{ id: "task", description: "Criar a tarefa" }],
                      }),
                    },
                  },
                  {
                    function: {
                      name: "create_task",
                      arguments: JSON.stringify({ source_id: sourceRef.id, title: "comprar pilhas" }),
                    },
                  },
                  {
                    function: {
                      name: "finish",
                      arguments: JSON.stringify({
                        message: "Pronto, criei a tarefa.",
                        completed: ["task"],
                        pending: [],
                        question: false,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    sourceRef.id = (
      await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Synthetic tasks", category_ids: [] })
    ).json.source.id;
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Crie a tarefa comprar pilhas",
      authorization: "auto",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("completed");
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.tools).toContain("create_task");
    expect(inputs[0]!.affinity).toBe("assistant-run-" + started.json.run.id);
    expect(
      await h.db.prepare("SELECT COUNT(*) n FROM source_items WHERE source_id=?1").bind(sourceRef.id).first("n"),
    ).toBe(1);
    expect((await h.request(user.token, "GET", "/api/assistant/runs/" + started.json.run.id)).json.run.message).toBe(
      "Pronto, criei a tarefa.",
    );
  });
  it("refuses a finish sent alongside a failed call and returns every result to the model", async () => {
    let index = 0,
      feedback: { name?: string; content: string }[] = [];
    const ai = {
      run: async (_model: string, input: { messages: { role: string; name?: string; content: string }[] }) => {
        if (index++ === 0)
          return {
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      function: {
                        name: "plan",
                        arguments: JSON.stringify({ steps: [{ id: "task", description: "Criar a tarefa" }] }),
                      },
                    },
                    {
                      function: {
                        name: "create_task",
                        arguments: JSON.stringify({ source_id: crypto.randomUUID(), title: "comprar pilhas" }),
                      },
                    },
                    {
                      function: {
                        name: "finish",
                        arguments: JSON.stringify({
                          message: "Pronto.",
                          completed: ["task"],
                          pending: [],
                          question: false,
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          };
        feedback = input.messages.filter((message) => message.role === "tool");
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "finish",
                      arguments: JSON.stringify({
                        message: "Não encontrei a lista de tarefas.",
                        completed: [],
                        pending: ["Criar a tarefa"],
                        question: false,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Crie a tarefa comprar pilhas",
      authorization: "organize",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("running");
    await advanceRun(env, user.id, started.json.run.id);
    expect(feedback.map((message) => message.name)).toEqual(["plan", "create_task", "finish"]);
    expect(JSON.parse(feedback[2]!.content)).toMatchObject({ ok: false, error: "finish_after_failure" });
    const run = (await h.request(user.token, "GET", "/api/assistant/runs/" + started.json.run.id)).json.run;
    expect(run.message).toBe("Não encontrei a lista de tarefas.");
    expect(run.effects).toHaveLength(0);
  });
  it("closes calls an interrupted round left without a result before the next inference", async () => {
    let seen: { role: string; name?: string; content: string; tool_call_id?: string }[] = [];
    const ai = {
      run: async (_model: string, input: { messages: typeof seen }) => {
        seen = input.messages;
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "finish",
                      arguments: JSON.stringify({ message: "Done.", completed: [], pending: [], question: false }),
                    },
                  },
                ],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analyze this goal",
      authorization: "analyze",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    const run = (await loadRun(env, user.id, started.json.run.id))!;
    run.checkpoint.messages.push(
      {
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "a", type: "function", function: { name: "get_week_overview", arguments: "{}" } },
          { id: "b", type: "function", function: { name: "search_user_items", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "a", name: "get_week_overview", content: JSON.stringify({ ok: true }) },
    );
    await saveRun(env, run.row, run.checkpoint, "running");
    await advanceRun(env, user.id, started.json.run.id);
    expect(JSON.parse(seen.find((message) => message.tool_call_id === "b")!.content)).toMatchObject({
      error: "not_executed",
    });
  });
  it("asks once for removals the model sent as separate calls in one response", async () => {
    const sourceRef: { id?: string } = {},
      itemIds: string[] = [];
    let index = 0;
    const ai = {
      run: async () =>
        index++ === 0
          ? {
              choices: [
                {
                  message: {
                    content: "Vou apagar as 3 tarefas sintéticas.",
                    tool_calls: itemIds.map((item_id) => ({
                      function: {
                        name: "delete_item",
                        arguments: JSON.stringify({ source_id: sourceRef.id, item_id }),
                      },
                    })),
                  },
                },
              ],
            }
          : {
              choices: [
                {
                  message: {
                    tool_calls: [
                      {
                        function: {
                          name: "finish",
                          arguments: JSON.stringify({
                            message: "Apaguei as 3 tarefas.",
                            completed: [],
                            pending: [],
                            question: false,
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    sourceRef.id = (
      await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Synthetic tasks", category_ids: [] })
    ).json.source.id;
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < 3; i++) {
      const created = (await capability("create_task")!.execute(
        { source_id: sourceRef.id, title: "Synthetic " + i },
        { env, userId: user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
      )) as { data: { id: string } };
      itemIds.push(created.data.id);
    }
    const count = () =>
      h.db.prepare("SELECT COUNT(*) n FROM source_items WHERE source_id=?1").bind(sourceRef.id).first<number>("n");
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Apague as 3 tarefas sintéticas",
      authorization: "organize",
    });
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("waiting");
    const run = (await loadRun(env, user.id, started.json.run.id))!;
    expect(run.checkpoint.awaiting?.name).toBe("batch");
    expect(await count()).toBe(3);
    expect(
      (
        await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/confirm", {
          effect_id: run.checkpoint.awaiting!.id,
          approve: true,
        })
      ).status,
    ).toBe(200);
    await advanceRun(env, user.id, started.json.run.id);
    expect(await count()).toBe(0);
    expect(await advanceRun(env, user.id, started.json.run.id)).toBe("completed");
  });
  it("bills cached prompt tokens at the cached rate", () => {
    const model = ASSISTANT_RUN_MODELS.fast;
    expect(usageNeurons(model, 10_000, 500)).toBe(Math.ceil((10_000 * model.input) / 1e6 + (500 * model.output) / 1e6));
    expect(usageNeurons(model, 10_000, 500, 8_000)).toBe(
      Math.ceil((2_000 * model.input) / 1e6 + (8_000 * model.cached) / 1e6 + (500 * model.output) / 1e6),
    );
    expect(usageNeurons(model, 10_000, 500, 50_000)).toBe(
      Math.ceil((10_000 * model.cached) / 1e6 + (500 * model.output) / 1e6),
    );
  });
  it("plans and recovers with the full model and executes with the fast one", () => {
    const step = { id: "a", description: "Step", status: "pending" as const };
    expect(runModelFor({ steps: [], messages: [] })).toBe(ASSISTANT_RUN_MODELS.deep);
    expect(runModelFor({ steps: [], messages: [{ role: "user", content: "Anota comprar uma pilha amanhã" }] })).toBe(
      ASSISTANT_RUN_MODELS.fast,
    );
    expect(
      runModelFor({
        steps: [],
        messages: [{ role: "user", content: "Me ajuda a pensar numa semana que não fique pesada?" }],
      }),
    ).toBe(ASSISTANT_RUN_MODELS.deep);
    expect(
      runModelFor({
        steps: [step],
        messages: [{ role: "tool", tool_call_id: "1", name: "tasks_read", content: JSON.stringify({ documents: [] }) }],
      }),
    ).toBe(ASSISTANT_RUN_MODELS.fast);
    // A failed tool is recovered on Flash: the full model's slow rounds were the multi-minute stalls.
    expect(
      runModelFor({
        steps: [step],
        messages: [
          { role: "tool", tool_call_id: "1", name: "batch", content: JSON.stringify({ ok: false, problems: [] }) },
        ],
      }),
    ).toBe(ASSISTANT_RUN_MODELS.fast);
  });
  it("discovers capabilities from natural-language keywords without copying the whole catalog into history", async () => {
    let index = 0,
      discoveryLength = 0,
      discoveryNames: string[] = [],
      systemPrompt = "",
      availableTools: string[] = [];
    const ai = {
      run: async (
        _model: string,
        input: {
          messages: { role: string; name?: string; content: string }[];
          tools: { function: { name: string } }[];
        },
      ) => {
        if (index++ === 0)
          return {
            choices: [
              {
                message: {
                  tool_calls: [
                    {
                      function: {
                        name: "discover",
                        arguments: JSON.stringify({ query: "web search official sources internet pesquisa" }),
                      },
                    },
                  ],
                },
              },
            ],
          };
        const discovery = input.messages.findLast((message) => message.role === "tool" && message.name === "discover");
        discoveryLength = discovery?.content.length ?? 0;
        discoveryNames = discovery ? JSON.parse(discovery.content).map((entry: { name: string }) => entry.name) : [];
        systemPrompt = input.messages[0]!.content;
        availableTools = input.tools.map((tool) => tool.function.name);
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "finish",
                      arguments: JSON.stringify({ message: "Analyzed.", completed: [], pending: [], question: false }),
                    },
                  },
                ],
              },
            },
          ],
        };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai, ASSISTANT_DAILY_NEURONS: "1000000" });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analyze current official sources",
      authorization: "analyze",
    });
    const env = {
      DB: h.db,
      AI: ai,
      APP_ENV: "test",
      ASSISTANT_DAILY_NEURONS: "1000000",
      ASSISTANT_WEB_SEARCH: "1",
    } as unknown as Env;
    await advanceRun(env, user.id, started.json.run.id);
    await advanceRun(env, user.id, started.json.run.id);
    expect(index).toBe(2);
    expect(discoveryLength).toBeGreaterThan(0);
    expect(discoveryLength).toBeLessThan(4_000);
    expect(discoveryNames).toContain("search_web");
    expect(availableTools).toContain("search_web");
    expect(systemPrompt).toContain("create or reuse an Area before creating its resources");
  });
  it("compacts large historical discovery and study receipts without losing their identity", () => {
    const discovery = compactAssistantMessage({
      role: "tool",
      name: "discover",
      tool_call_id: "d",
      content: JSON.stringify(
        Array.from({ length: 100 }, (_, index) => ({
          name: `capability_${index}`,
          description: "x".repeat(100),
          risk: "read",
          source_types: ["test"],
        })),
      ),
    });
    expect(discovery.content.length).toBeLessThan(8_000);
    expect(JSON.parse(discovery.content)[0]).toEqual({ name: "capability_0", risk: "read", source_types: ["test"] });
    const receipt = compactAssistantMessage({
      role: "tool",
      name: "study_series",
      tool_call_id: "s",
      content: JSON.stringify({
        ok: true,
        data: {
          source_id: "source",
          series_id: "series",
          ids: Array.from({ length: 200 }, (_, index) => `id-${index}`),
          dates: Array.from({ length: 200 }, (_, index) => `2028-01-${String(index + 1).padStart(2, "0")}`),
        },
      }),
    });
    expect(JSON.parse(receipt.content)).toMatchObject({
      ok: true,
      data: {
        source_id: "source",
        series_id: "series",
        count: 200,
        first_date: "2028-01-01",
        last_date: "2028-01-200",
      },
    });
  });
  it("exposes Areas as organization categories and explains an invalid project link", async () => {
    expect(capability("organization_category_create")?.description).toContain("Area");
    h = await makeHarness();
    const user = await h.createUser();
    const result = await capability("project_update")!.execute(
      {
        area_id: crypto.randomUUID(),
        revision: 0,
        goal: "Synthetic goal",
        constraints: [],
        decisions: [],
        stages: [],
        resources: [],
      },
      { env: { DB: h.db, APP_ENV: "test" } as Env, userId: user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
    );
    expect(result).toMatchObject({
      ok: false,
      error: "not_found",
      recovery: expect.stringContaining("organization_category_create"),
    });
  });
  it("does not turn analysis into writes and retains unattempted plan steps", async () => {
    const calls = [
      ["discover", { names: ["organization_category_create"] }],
      [
        "plan",
        {
          steps: [
            { id: "first", description: "First requirement" },
            { id: "second", description: "Unattempted requirement" },
          ],
        },
      ],
      ["plan", { steps: [{ id: "first", description: "First requirement" }] }],
      [
        "organization_category_create",
        { type: "category.create", id: crypto.randomUUID(), base_version: null, data: { name: "Must not exist" } },
      ],
      ["finish", { message: "Analysis", completed: ["first"], pending: [], question: false }],
    ];
    let index = 0;
    const ai = {
      run: async () => {
        const [name, args] = calls[index++]!;
        return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] };
      },
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai });
    const user = await h.createUser();
    const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analyze only",
      authorization: "analyze",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < calls.length; i++) await advanceRun(env, user.id, started.json.run.id);
    const result = await loadRun(env, user.id, started.json.run.id);
    expect(result?.row.status).toBe("paused");
    expect(result?.checkpoint.pending).toContain("Unattempted requirement");
    expect(await h.db.prepare("SELECT COUNT(*) n FROM categories WHERE user_id=?1").bind(user.id).first("n")).toBe(0);
    result!.checkpoint.pause_reason = "confirmation_required";
    result!.checkpoint.awaiting = { id: crypto.randomUUID(), name: "delete_source", args: {} };
    await saveRun(env, result!.row, result!.checkpoint, "waiting");
    // An explicit analysis run never gains a write from a reply: the pending removal is declined.
    expect(
      (await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/resume", {})).status,
    ).toBe(409);
    expect(
      (
        await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/resume", {
          answer: "confirmo",
        })
      ).status,
    ).toBe(200);
    const declined = await loadRun(env, user.id, started.json.run.id);
    expect(declined?.checkpoint.awaiting).toBeUndefined();
    expect(declined?.checkpoint.confirmed_effects ?? []).toEqual([]);
  });
  it("binds an automatic follow-up authorization to the pending proposal and deduplicates retries", async () => {
    const calls = [
      ["authorize_goal", { intent: "analyze", user_quote: "Dê uma olhada" }],
      ["plan", { steps: [{ id: "register", description: "Register the supplied plan" }] }],
      [
        "finish",
        {
          message: "Posso registrar esse planejamento em uma nova fonte de Estudos?",
          completed: [],
          pending: [],
          question: true,
        },
      ],
      ["authorize_goal", { intent: "organize", user_quote: "Pode sim" }],
    ];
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
      message: "Dê uma olhada neste planejamento e me diga como registrar",
      authorization: "auto",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < calls.length; i++) await advanceRun(env, user.id, started.json.run.id);
    const waiting = await loadRun(env, user.id, started.json.run.id);
    expect(waiting?.row.status).toBe("waiting");
    expect(waiting?.checkpoint.authorization).toBe("analyze");
    expect(waiting?.checkpoint.pending_prompt).toMatchObject({
      question: "Posso registrar esse planejamento em uma nova fonte de Estudos?",
    });

    const messageId = crypto.randomUUID(),
      expectedRevision = waiting!.row.revision;
    const body = { answer: "Pode sim", message_id: messageId, expected_revision: expectedRevision };
    const resumed = await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/resume", body);
    expect(resumed.status).toBe(200);
    const checkpoint = await loadRun(env, user.id, started.json.run.id);
    expect(checkpoint?.checkpoint.authorization).toBe("auto");
    expect(checkpoint?.checkpoint.authorization_turn).toBe("Pode sim");
    expect(checkpoint?.checkpoint.pending_prompt).toBeUndefined();
    expect(checkpoint?.checkpoint.response_context).toMatchObject({
      prompt_id: waiting!.checkpoint.pending_prompt!.id,
      question: "Posso registrar esse planejamento em uma nova fonte de Estudos?",
      proposal: "Register the supplied plan",
      answer_id: messageId,
    });
    expect(checkpoint?.checkpoint.turns.at(-1)).toMatchObject({ id: messageId, role: "user", content: "Pode sim" });
    await advanceRun(env, user.id, started.json.run.id);
    const authorized = await loadRun(env, user.id, started.json.run.id);
    expect(authorized?.checkpoint.authorization).toBe("organize");

    const retried = await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/resume", body);
    expect(retried.status).toBe(200);
    expect(retried.json.run.revision).toBe(authorized!.row.revision);
    expect(
      (await loadRun(env, user.id, started.json.run.id))?.checkpoint.turns.filter((turn) => turn.id === messageId),
    ).toHaveLength(1);
  });
  it("returns the current run when a follow-up targets an obsolete revision", async () => {
    h = await makeHarness({ ASSISTANT_V2: "1" });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analyze this synthetic plan",
      authorization: "analyze",
    });
    const env = { DB: h.db, APP_ENV: "test" } as Env;
    const run = await loadRun(env, user.id, started.json.run.id);
    run!.checkpoint.pause_reason = "clarification_required";
    run!.checkpoint.pending_prompt = {
      id: crypto.randomUUID(),
      question: "Proceed?",
      proposal: "Create it",
      revision: run!.row.revision,
    };
    await saveRun(env, run!.row, run!.checkpoint, "waiting");
    const stale = await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/resume", {
      answer: "yes",
      message_id: crypto.randomUUID(),
      expected_revision: 0,
    });
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({
      error: "stale_run_revision",
      run: { id: started.json.run.id, revision: run!.row.revision },
    });
  });
  it("registers a supplied plan in a new linked source while preserving the existing study source", async () => {
    h = await makeHarness({ ASSISTANT_V2: "1" });
    const user = await h.createUser();
    const env = { DB: h.db, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    const areaId = crypto.randomUUID();
    await capability("organization_category_create")!.execute(
      { type: "category.create", id: areaId, base_version: null, data: { name: "Estudos" } },
      { env, userId: user.id, effectId: crypto.randomUUID(), timezone: "America/Sao_Paulo" },
    );
    const faculdade = await createSourceCommand(env, user.id, {
      type: "planner",
      title: "Faculdade",
      categoryIds: [areaId],
    });
    if (!faculdade.ok) throw new Error("setup");
    const noteId = crypto.randomUUID();
    let index = 0;
    const sequence = [
      "authorize_goal",
      "discover",
      "plan",
      "organization_read",
      "academic_read",
      "create_source",
      "study_schedule",
      "writing_page_create",
      "verify",
      "finish",
    ];
    const ai = {
      run: async (_model: string, input: { messages: { role: string; name?: string; content: string }[] }) => {
        const name = sequence[index++]!;
        const tool = (toolName: string) =>
          input.messages.findLast((message) => message.role === "tool" && message.name === toolName);
        const sourceId = tool("create_source")
          ? (JSON.parse(tool("create_source")!.content).data.source_id as string)
          : undefined;
        const args: Record<string, unknown> =
          name === "authorize_goal"
            ? { intent: "organize", user_quote: "quero que registre" }
            : name === "discover"
              ? {
                  names: [
                    "organization_read",
                    "academic_read",
                    "create_source",
                    "study_schedule",
                    "writing_page_create",
                  ],
                }
              : name === "plan"
                ? {
                    steps: [
                      { id: "source", description: "Create a new linked Studies source" },
                      { id: "schedule", description: "Preserve the supplied schedule" },
                      { id: "method", description: "Save the method and error log" },
                    ],
                  }
                : name === "organization_read" || name === "academic_read"
                  ? { after: 0, limit: 100 }
                  : name === "create_source"
                    ? { type: "planner", title: "Reta final FUVEST — 21/09 a 05/10", category_ids: [areaId] }
                    : name === "study_schedule"
                      ? {
                          source_id: sourceId,
                          items: [
                            {
                              title: "Revisão de Matemática",
                              date: "2026-09-21",
                              duration_minutes: 180,
                              discipline: "Matemática",
                            },
                            {
                              title: "Simulado completo",
                              date: "2026-10-04",
                              duration_minutes: 300,
                              discipline: "Geral",
                              notes: "Exceção de cinco horas",
                            },
                            {
                              title: "Descanso e leitura livre",
                              date: "2026-10-05",
                              notes: "Transição para o Ferretto",
                            },
                          ],
                        }
                      : name === "writing_page_create"
                        ? {
                            type: "page.create",
                            id: noteId,
                            base_version: null,
                            data: {
                              kind: "page",
                              title: "Método e registro de erros",
                              body: "10 questões por dia. Erros: C, R, P, I, A e D.",
                              category_id: areaId,
                              source_id: sourceId,
                            },
                          }
                        : name === "verify"
                          ? {
                              effect_ids: JSON.parse(
                                input.messages
                                  .find((message) => message.content.includes("Unverified effect IDs: "))!
                                  .content.split("Unverified effect IDs: ")[1]!,
                              ).map((effect: { id: string }) => effect.id),
                            }
                          : {
                              message: `Planejamento registrado: [abrir Estudos](/source/${sourceId}). Método vinculado ao projeto.`,
                              completed: ["source", "schedule", "method"],
                              pending: [],
                              question: false,
                            };
        return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] };
      },
    };
    env.AI = ai as unknown as Ai;
    const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Eu quero que registre este planejamento para a FUVEST",
      authorization: "auto",
    });
    for (let i = 0; i < 6; i++) await advanceRun(env, user.id, started.json.run.id);
    // Creating a new Studies source asks first; filling the source it created does not ask again.
    const asking = (await loadRun(env, user.id, started.json.run.id))!;
    expect(asking.checkpoint.awaiting?.name).toBe("create_source");
    await h.request(user.token, "POST", "/api/assistant/runs/" + started.json.run.id + "/confirm", {
      effect_id: asking.checkpoint.awaiting!.id,
      approve: true,
    });
    for (let i = 0; i < 5; i++) await advanceRun(env, user.id, started.json.run.id);
    const result = await loadRun(env, user.id, started.json.run.id);
    expect(result?.row.status).toBe("completed");
    expect(result?.checkpoint.message).toMatch(/\/source\/[0-9a-f-]+/);
    const sources = await h.db
      .prepare("SELECT id,title FROM sources WHERE user_id=?1 AND type='planner' ORDER BY title")
      .bind(user.id)
      .all<{ id: string; title: string }>();
    expect(sources.results.map((source) => source.title)).toEqual(["Faculdade", "Reta final FUVEST — 21/09 a 05/10"]);
    expect(
      await h.db.prepare("SELECT COUNT(*) n FROM source_categories WHERE category_id=?1").bind(areaId).first("n"),
    ).toBe(2);
    const created = sources.results.find((source) => source.title.startsWith("Reta final"))!;
    const items = await h.db
      .prepare("SELECT title,payload_json FROM source_items WHERE source_id=?1 ORDER BY position")
      .bind(created.id)
      .all<{ title: string; payload_json: string }>();
    expect(items.results).toHaveLength(3);
    expect(JSON.parse(items.results[1]!.payload_json).duration_minutes).toBe(300);
    expect(JSON.parse(items.results[2]!.payload_json).duration_minutes).toBeUndefined();
    expect(
      await h.db.prepare("SELECT source_id,category_id,title,body FROM note_pages WHERE id=?1").bind(noteId).first(),
    ).toMatchObject({ source_id: created.id, category_id: areaId, title: "Método e registro de erros" });
  }, 30_000);
  it("creates distinct study phases, preserves completed occurrences, and archives without deleting", async () => {
    h = await makeHarness();
    const user = await h.createUser();
    const env = { DB: h.db, APP_ENV: "test" } as Env;
    const first = await createSourceCommand(env, user.id, { type: "planner", title: "Phase one" });
    const second = await createSourceCommand(env, user.id, { type: "planner", title: "Phase two" });
    if (!first.ok || !second.ok) throw new Error("setup");
    expect(first.sourceId).not.toBe(second.sourceId);
    const operationId = crypto.randomUUID();
    const input = {
      source_id: first.sourceId,
      title: "Synthetic study",
      start: "2028-01-01",
      end: "2028-03-01",
      duration_minutes: 45,
      mode: "spaced",
      reviewOffsets: [0, 1, 7, 30],
    };
    const series = await createStudySeries(env, user.id, operationId, input);
    expect(series.ok).toBe(true);
    await createStudySeries(env, user.id, operationId, input);
    const items = await h.db
      .prepare(
        "SELECT i.id,json_extract(i.payload_json,'$.date') date,v.version FROM source_items i JOIN academic_sync_versions v ON v.id=i.id AND v.resource='item' WHERE i.source_id=?1 ORDER BY date",
      )
      .bind(first.sourceId)
      .all<{ id: string; date: string; version: number }>();
    expect(items.results).toHaveLength(4);
    const done = items.results[0]!;
    await h.db
      .prepare("INSERT INTO completion_log(source_key,user_id,source_id,scope_key,done) VALUES(?1,?2,?3,?4,1)")
      .bind(sourceKey(first.sourceId, done.date, done.id), user.id, first.sourceId, done.date)
      .run();
    const changed = await replanStudies(env, user.id, crypto.randomUUID(), {
      source_id: first.sourceId,
      today: "2028-01-01",
      changes: items.results.map((x) => ({ id: x.id, version: x.version, from: x.date, to: "2028-03-01" })),
    });
    expect(changed.ok).toBe(true);
    expect(
      await h.db
        .prepare("SELECT json_extract(payload_json,'$.date') date FROM source_items WHERE id=?1")
        .bind(done.id)
        .first("date"),
    ).toBe("2028-01-01");
    expect(
      await h.db
        .prepare(
          "SELECT COUNT(*) n FROM source_items WHERE source_id=?1 AND json_extract(payload_json,'$.date')='2028-03-01'",
        )
        .bind(first.sourceId)
        .first("n"),
    ).toBe(3);
    await updateSourceCommand(env, user.id, first.sourceId, { archived: true });
    await updateSourceCommand(env, user.id, first.sourceId, { hidden: false });
    expect(await h.db.prepare("SELECT hidden FROM sources WHERE id=?1").bind(first.sourceId).first("hidden")).toBe(1);
    expect(
      await h.db.prepare("SELECT COUNT(*) n FROM completion_log WHERE source_id=?1").bind(first.sourceId).first("n"),
    ).toBe(1);
  });
  it("creates an idempotent explicit study schedule without changing supplied dates or durations", async () => {
    h = await makeHarness();
    const user = await h.createUser();
    const env = { DB: h.db, APP_ENV: "test" } as Env;
    const source = await createSourceCommand(env, user.id, { type: "planner", title: "Nova etapa" });
    if (!source.ok) throw new Error("setup");
    const operationId = crypto.randomUUID();
    const input = {
      source_id: source.sourceId,
      items: [
        { title: "Revisão geral", date: "2026-09-21", duration_minutes: 180, discipline: "Geral" },
        {
          title: "Simulado completo",
          date: "2026-10-04",
          duration_minutes: 300,
          discipline: "Geral",
          notes: "Exceção de cinco horas",
        },
        { title: "Descanso e leitura livre", date: "2026-10-05", notes: "Transição para a próxima etapa" },
      ],
    };
    expect((await createStudySchedule(env, user.id, operationId, input)).ok).toBe(true);
    expect((await createStudySchedule(env, user.id, operationId, input)).ok).toBe(true);
    const rows = await h.db
      .prepare("SELECT title,payload_json FROM source_items WHERE source_id=?1 ORDER BY position")
      .bind(source.sourceId)
      .all<{ title: string; payload_json: string }>();
    expect(rows.results).toHaveLength(3);
    expect(rows.results.map((row) => ({ title: row.title, ...JSON.parse(row.payload_json) }))).toEqual([
      expect.objectContaining({
        title: "Revisão geral",
        date: "2026-09-21",
        duration_minutes: 180,
        discipline: "Geral",
      }),
      expect.objectContaining({
        title: "Simulado completo",
        date: "2026-10-04",
        duration_minutes: 300,
        notes: "Exceção de cinco horas",
      }),
      expect.objectContaining({
        title: "Descanso e leitura livre",
        date: "2026-10-05",
        notes: "Transição para a próxima etapa",
      }),
    ]);
  });
  it("rejects linking a source to another account's Area through the shared operation", async () => {
    h = await makeHarness();
    const a = await h.createUser(),
      b = await h.createUser();
    const env = { DB: h.db, APP_ENV: "test" } as Env;
    const areaId = crypto.randomUUID();
    await capability("organization_category_create")!.execute(
      { type: "category.create", id: areaId, base_version: null, data: { name: "Private" } },
      { env, userId: b.id, effectId: crypto.randomUUID(), timezone: "UTC" },
    );
    const source = await createSourceCommand(env, a.id, { type: "planner", title: "Mine" });
    if (!source.ok) throw new Error("setup");
    expect(await updateSourceCommand(env, a.id, source.sourceId, { category_ids: [areaId] })).toMatchObject({
      ok: false,
    });
  });
  it("reserves the shared budget atomically and refuses an uncertain replay", async () => {
    h = await makeHarness({ ASSISTANT_DAILY_NEURONS: "100" });
    const env = { DB: h.db, ASSISTANT_DAILY_NEURONS: "100" } as Env;
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => reserveBudget(env, String(i), "neurons", 30)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await h.db.prepare("SELECT reserved FROM assistant_budget").first("reserved")).toBe(90);
    const id = String(results.findIndex((r) => r.status === "fulfilled"));
    await expect(reserveBudget(env, id, "neurons", 30)).rejects.toThrow("assistant_budget_exhausted");
    await settleBudget(env, id, "neurons", 7);
    expect(await h.db.prepare("SELECT reserved FROM assistant_budget").first("reserved")).toBe(67);
    expect(
      await h.db.prepare("SELECT amount FROM assistant_budget_reservations WHERE id=?1").bind(id).first("amount"),
    ).toBe(7);
    await reserveBudget(env, "measured-over-estimate", "neurons", 10);
    await settleBudget(env, "measured-over-estimate", "neurons", 15);
    expect(await h.db.prepare("SELECT reserved FROM assistant_budget").first("reserved")).toBe(82);
    expect(
      await h.db
        .prepare("SELECT amount FROM assistant_budget_reservations WHERE id='measured-over-estimate'")
        .first("amount"),
    ).toBe(15);
  });
  it("limits daily neuron usage per account without consuming another account's share", async () => {
    h = await makeHarness({ ASSISTANT_DAILY_NEURONS: "100", ASSISTANT_USER_DAILY_NEURONS: "50" });
    const env = { DB: h.db, ASSISTANT_DAILY_NEURONS: "100", ASSISTANT_USER_DAILY_NEURONS: "50" } as Env;
    await reserveBudget(env, "a-1", "neurons", 30, "account-a");
    await expect(reserveBudget(env, "a-2", "neurons", 30, "account-a")).rejects.toMatchObject({
      resource: "user_neurons",
    });
    await reserveBudget(env, "b-1", "neurons", 30, "account-b");
    expect(await h.db.prepare("SELECT reserved FROM assistant_budget WHERE resource='neurons'").first("reserved")).toBe(
      60,
    );
  });
  it("settles a pessimistic model reservation from the provider's final token usage", async () => {
    const ai = {
      run: async () => ({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  function: {
                    name: "finish",
                    arguments: JSON.stringify({ message: "Analyzed.", completed: [], pending: [], question: false }),
                  },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }),
    };
    h = await makeHarness({ ASSISTANT_V2: "1", AI: ai, ASSISTANT_DAILY_NEURONS: "1000000" });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Analyze this synthetic plan",
      authorization: "analyze",
    });
    const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    await advanceRun(env, user.id, started.json.run.id);
    // No plan yet, so this is a planning call on the full model: 100 input and 50 output tokens.
    expect(await h.db.prepare("SELECT reserved FROM assistant_budget WHERE resource='neurons'").first("reserved")).toBe(
      Math.ceil((100 * ASSISTANT_RUN_MODELS.deep.input) / 1e6 + (50 * ASSISTANT_RUN_MODELS.deep.output) / 1e6),
    );
  });
  it("does not apply the durable-run budget gate to the legacy assistant rollout flag", async () => {
    const run = async () => ({ choices: [{ message: { content: "{}", tool_calls: [] } }] });
    h = await makeHarness({ ASSISTANT_V2: "1", AI: { run } });
    const env = { DB: h.db, APP_ENV: "test", ASSISTANT_V2: "1", AI: { run } } as unknown as Env;
    await expect(runAssistantUserIntentPreflight(env, { message: "Analise este plano" })).resolves.toBeDefined();
  });
  it("reports unavailable research to the agent without blocking authorized local organization", async () => {
    const calls = [
      ["discover", { names: ["search_web"] }],
      ["plan", { steps: [{ id: "local", description: "Register supplied facts locally" }] }],
      ["search_web", { query: "synthetic current fact" }],
    ];
    let index = 0;
    const ai = {
      run: async () => {
        const [name, args] = calls[index++]!;
        return { choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] };
      },
    };
    h = await makeHarness({
      ASSISTANT_V2: "1",
      AI: ai,
      ASSISTANT_DAILY_NEURONS: "1000000",
      ASSISTANT_MONTHLY_SEARCHES: "0",
    });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation.json.conversation.id,
      message: "Registre o plano fornecido e pesquise se puder",
      authorization: "organize",
    });
    const env = {
      DB: h.db,
      AI: ai,
      APP_ENV: "test",
      ASSISTANT_DAILY_NEURONS: "1000000",
      ASSISTANT_MONTHLY_SEARCHES: "0",
      ASSISTANT_WEB_SEARCH: "1",
    } as unknown as Env;
    for (let i = 0; i < calls.length; i++) await advanceRun(env, user.id, started.json.run.id);
    const run = await loadRun(env, user.id, started.json.run.id);
    expect(run?.row.status).toBe("running");
    expect(run?.checkpoint.pause_reason).toBeUndefined();
    expect(run?.checkpoint.messages.at(-1)?.content).toContain("research_budget_exhausted");
  });
  it("stores encrypted checkpoints, preserves request identity and isolates accounts", async () => {
    h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64"), ASSISTANT_V2: "1" });
    const a = await h.createUser(),
      b = await h.createUser();
    const conversation = await h.request(a.token, "POST", "/api/assistant/conversations", {});
    const input = {
      conversation_id: conversation.json.conversation.id,
      request_id: crypto.randomUUID(),
      message: "Objetivo sintético confidencial",
      authorization: "analyze",
    };
    const first = await h.request(a.token, "POST", "/api/assistant/runs", input);
    expect(first.status).toBe(201);
    const second = await h.request(a.token, "POST", "/api/assistant/runs", input);
    expect(second.json.run.id).toBe(first.json.run.id);
    expect((await h.request(b.token, "GET", "/api/assistant/runs/" + first.json.run.id)).status).toBe(404);
    const row = await h.db.prepare("SELECT checkpoint,checkpoint_enc FROM assistant_runs").first();
    expect(row?.checkpoint).toBe("{}");
    expect(row?.checkpoint_enc).not.toContain(input.message);
    expect(first.json.run.objective).toBe(input.message);
  });
  it("fails a run that stopped writing for 30 minutes, so the conversation is no longer busy forever", async () => {
    h = await makeHarness({ ASSISTANT_V2: "1", AI: { run: async () => ({}) } });
    const user = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const id = conversation.json.conversation.id;
    const fresh = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: id,
      message: "Analyze this goal",
      authorization: "analyze",
    });
    expect((await h.request(user.token, "GET", "/api/assistant/runs/" + fresh.json.run.id)).json.run.status).toBe(
      "queued",
    );
    expect((await h.request(user.token, "DELETE", "/api/assistant/conversations/" + id)).status).toBe(409);
    const old = new Date(Date.now() - 31 * 60_000).toISOString();
    await h.db.prepare("UPDATE assistant_runs SET updated_at=?1 WHERE id=?2").bind(old, fresh.json.run.id).run();
    expect((await h.request(user.token, "GET", "/api/assistant/runs/" + fresh.json.run.id)).json.run.status).toBe(
      "failed",
    );
    expect((await h.request(user.token, "DELETE", "/api/assistant/conversations/" + id)).status).toBe(204);
  });
});

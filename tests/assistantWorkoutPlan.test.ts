import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  await h?.dispose();
  h = undefined;
});

it("delivers all sessions and exercises of the workout plan, including those outside Today", async () => {
  let toolResult: unknown;
  h = await makeHarness({
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const result = (input.messages ?? []).findLast((entry) => entry.role === "tool");
        if (result) {
          toolResult = JSON.parse(result.content);
          return { choices: [{ message: { content: "Esta é sua ficha.", tool_calls: [] } }] };
        }
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "read-plan",
                    function: {
                      name: "get_workout_plan",
                      arguments: JSON.stringify({ source_id: "academia" }),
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
    .bind(`ent-${user.id}`, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position,hidden) VALUES ('academia',?1,'workout','Academia',?2,0,1)",
    )
    .bind(user.id, JSON.stringify({ mode: "sequence" }))
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('upper','academia',?1,'workout','Upper',?2,0)",
    )
    .bind(
      user.id,
      JSON.stringify({ entries: [{ id: "supino", name: "Supino", sets: 4, repMin: 6, repMax: 8, restSec: 120 }] }),
    )
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('lower','academia',?1,'workout','Lower',?2,1)",
    )
    .bind(
      user.id,
      JSON.stringify({ entries: [{ id: "agachamento", name: "Agachamento", sets: 3, repMin: 8, repMax: 10 }] }),
    )
    .run();

  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "leia os dados da fonte Academia",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  expect(toolResult).toMatchObject({
    ok: true,
    data: {
      source: { title: "Academia", hidden: true },
      sessions: [
        { title: "Upper", exercises: [{ name: "Supino", sets: 4, repMin: 6, repMax: 8, restSec: 120 }] },
        { title: "Lower", exercises: [{ name: "Agachamento", sets: 3, repMin: 8, repMax: 10 }] },
      ],
      complete: true,
    },
  });
});

it("answers with the full plan even when the model would try to conclude from Today's summary", async () => {
  h = await makeHarness({
    AI: {
      run: async () => ({
        choices: [{ message: { content: "Só existe o treino Upper, sem exercícios.", tool_calls: [] } }],
      }),
    },
  });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('academia',?1,'workout','Academia','{}',0)",
    )
    .bind(user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('upper','academia',?1,'workout','Upper',?2,0)",
    )
    .bind(user.id, JSON.stringify({ entries: [{ id: "supino", name: "Supino", sets: 4, repMin: 6, repMax: 8 }] }))
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('lower','academia',?1,'workout','Lower',?2,1)",
    )
    .bind(
      user.id,
      JSON.stringify({ entries: [{ id: "agachamento", name: "Agachamento", sets: 3, repMin: 8, repMax: 10 }] }),
    )
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "me dê minha ficha de treino completa em texto aqui",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  expect((response.json as { message: string }).message).toContain("Upper");
  expect((response.json as { message: string }).message).toContain("Supino");
  expect((response.json as { message: string }).message).toContain("Lower");
  expect((response.json as { message: string }).message).toContain("Agachamento");
});

it("does not reveal another account's plan and tells when the page is not the last", async () => {
  const results: unknown[] = [];
  let call = 0;
  h = await makeHarness({
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const tools = (input.messages ?? []).filter((entry) => entry.role === "tool");
        if (tools.length > results.length) results.push(JSON.parse(tools.at(-1)!.content));
        const args = call++ === 0 ? { source_id: "academia", cursor: 0 } : { source_id: "privada" };
        if (call <= 2)
          return {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    { id: `call-${call}`, function: { name: "get_workout_plan", arguments: JSON.stringify(args) } },
                  ],
                },
              },
            ],
          };
        return { choices: [{ message: { content: "Consulta concluída.", tool_calls: [] } }] };
      },
    },
  });
  const user = await h.createUser();
  const other = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('academia',?1,'workout','Academia','{}',0)",
    )
    .bind(user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('privada',?1,'workout','Privada','{}',0)",
    )
    .bind(other.id)
    .run();
  for (let i = 0; i < 51; i++) {
    await h.db
      .prepare(
        "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES (?1,'academia',?2,'workout',?3,'{}',?4)",
      )
      .bind(`s-${i}`, user.id, `Sessão ${i}`, i)
      .run();
  }
  await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "mostre minha ficha inteira",
    request_id: crypto.randomUUID(),
  });
  expect(results[0]).toMatchObject({ ok: true, data: { complete: false, next_cursor: 50 } });
  expect((results[0] as { data: { sessions: unknown[] } }).data.sessions).toHaveLength(50);
  expect(results[1]).toMatchObject({ ok: false, error: "not_found" });
});

it("adds an exercise to the requested session without replacing existing exercises", async () => {
  let round = 0;
  h = await makeHarness({
    AI: {
      run: async () => {
        round++;
        return round === 1
          ? {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "add-exercise",
                        function: {
                          name: "add_workout_exercise",
                          arguments: JSON.stringify({
                            source_id: "academia",
                            session_id: "upper",
                            name: "Remada",
                            sets: 3,
                            repMin: 8,
                            repMax: 10,
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }
          : { choices: [{ message: { content: "Adicionei Remada ao treino Upper.", tool_calls: [] } }] };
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
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('academia',?1,'workout','Academia','{}',0)",
    )
    .bind(user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('upper','academia',?1,'workout','Upper',?2,0)",
    )
    .bind(user.id, JSON.stringify({ entries: [{ id: "supino", name: "Supino", sets: 4 }] }))
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "adicione Remada 3 séries de 8 a 10 na sessão Upper da Academia",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  const row = await h.db
    .prepare("SELECT payload_json FROM source_items WHERE id='upper' AND source_id='academia'")
    .first<{ payload_json: string }>();
  const entries = (
    JSON.parse(row!.payload_json) as {
      entries: Array<{ id: string; name: string; sets: number; repMin?: number; repMax?: number }>;
    }
  ).entries;
  expect(entries).toMatchObject([
    { id: "supino", name: "Supino", sets: 4 },
    { name: "Remada", sets: 3, repMin: 8, repMax: 10 },
  ]);
  expect(entries[1]?.id).toBeTruthy();
});

it.each([
  {
    tool: "update_workout_exercise",
    args: { name: "Supino inclinado", sets: 3, repMin: 8 },
    expected: [
      { id: "supino", name: "Supino inclinado", sets: 3, repMin: 8 },
      { id: "remada", name: "Remada", sets: 4 },
    ],
  },
  { tool: "remove_workout_exercise", args: {}, expected: [{ id: "remada", name: "Remada", sets: 4 }] },
])("$tool preserves the other exercises in the session", async ({ tool, args, expected }) => {
  let round = 0;
  h = await makeHarness({
    AI: {
      run: async () =>
        ++round === 1
          ? {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "exercise-change",
                        function: {
                          name: tool,
                          arguments: JSON.stringify({
                            source_id: "academia",
                            session_id: "upper",
                            exercise_id: "supino",
                            ...args,
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }
          : { choices: [{ message: { content: "Exercício alterado.", tool_calls: [] } }] },
    },
  });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('academia',?1,'workout','Academia','{}',0)",
    )
    .bind(user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('upper','academia',?1,'workout','Upper',?2,0)",
    )
    .bind(
      user.id,
      JSON.stringify({
        entries: [
          { id: "supino", name: "Supino", sets: 4, repMin: 6 },
          { id: "remada", name: "Remada", sets: 4 },
        ],
      }),
    )
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message:
      tool === "update_workout_exercise"
        ? "mude o Supino da sessão Upper da Academia para Supino inclinado, 3 séries de 8"
        : "remova o Supino da sessão Upper da Academia",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  const row = await h.db
    .prepare("SELECT payload_json FROM source_items WHERE id='upper' AND source_id='academia'")
    .first<{ payload_json: string }>();
  expect(JSON.parse(row!.payload_json).entries).toMatchObject(expected);
});

it("creates a workout session with focus and days without replacing the plan", async () => {
  let round = 0;
  h = await makeHarness({
    AI: {
      run: async () =>
        ++round === 1
          ? {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "create-lower",
                        function: {
                          name: "create_workout_session",
                          arguments: JSON.stringify({
                            source_id: "academia",
                            title: "Lower",
                            focus: "Pernas",
                            days: ["monday", "thursday"],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }
          : { choices: [{ message: { content: "Criei Lower.", tool_calls: [] } }] },
    },
  });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('academia',?1,'workout','Academia','{}',0)",
    )
    .bind(user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('upper','academia',?1,'workout','Upper','{}',0)",
    )
    .bind(user.id)
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "crie a sessão Lower com foco Pernas para segunda e quinta na Academia",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  const rows = await h.db
    .prepare("SELECT title,payload_json FROM source_items WHERE source_id='academia' ORDER BY position")
    .all<{ title: string; payload_json: string }>();
  expect(rows.results.map((row) => row.title)).toEqual(["Upper", "Lower"]);
  expect(JSON.parse(rows.results[1]!.payload_json)).toMatchObject({ focus: "Pernas", dow: [1, 4], entries: [] });
});

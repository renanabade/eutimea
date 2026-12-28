import { afterEach, expect, it } from "vitest";
import { pomodoroPhases, scheduleStudyBlocks } from "../worker/lib/assistantAvailability";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  await h?.dispose();
  h = undefined;
});

it("fits three blocks with a break without crossing busy time or overlapping blocks", () => {
  const result = scheduleStudyBlocks(
    [
      {
        date: "2026-09-21",
        free_windows: [
          { start: "09:00", end: "09:50", minutes: 50 },
          { start: "10:20", end: "12:00", minutes: 100 },
        ],
      },
      { date: "2026-09-22", free_windows: [{ start: "08:00", end: "12:00", minutes: 240 }] },
    ],
    [
      { title: "Teoria", duration_minutes: 50 },
      { title: "Exercícios", duration_minutes: 50 },
      { title: "Revisão", duration_minutes: 50 },
    ],
    10,
  );
  expect(result[0]).toEqual({
    date: "2026-09-22",
    blocks: [
      { title: "Teoria", start: "08:00", end: "08:50" },
      { title: "Exercícios", start: "09:00", end: "09:50" },
      { title: "Revisão", start: "10:00", end: "10:50" },
    ],
  });
});

it("allows exploring another distribution without imposing a fatigue rule", () => {
  const days = [
    {
      date: "2026-09-22",
      free_windows: [
        { start: "07:00", end: "12:00", minutes: 300 },
        { start: "14:00", end: "20:00", minutes: 360 },
      ],
    },
  ];
  const blocks = [
    { title: "Tema A", duration_minutes: 50 },
    { title: "Tema B", duration_minutes: 50 },
    { title: "Tema C", duration_minutes: 50 },
  ];
  expect(scheduleStudyBlocks(days, blocks, 10)[0]?.blocks[0]?.start).toBe("07:00");
  expect(scheduleStudyBlocks(days, blocks, 10, "14:00")[0]?.blocks[0]?.start).toBe("14:00");
});

it("computes the duration and each Pomodoro phase without rounding times", () => {
  expect(pomodoroPhases("07:00", 3, 25, 5)).toEqual([
    { kind: "focus", start: "07:00", end: "07:25" },
    { kind: "break", start: "07:25", end: "07:30" },
    { kind: "focus", start: "07:30", end: "07:55" },
    { kind: "break", start: "07:55", end: "08:00" },
    { kind: "focus", start: "08:00", end: "08:25" },
  ]);
});

it("offers the chat three concrete blocks with a break within the account's availability", async () => {
  let toolResult: unknown;
  h = await makeHarness({
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const tool = (input.messages ?? []).findLast((entry) => entry.role === "tool");
        if (tool) {
          toolResult = JSON.parse(tool.content);
          return { choices: [{ message: { content: "Aqui estão os blocos.", tool_calls: [] } }] };
        }
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "study-1",
                    function: {
                      name: "get_study_block_slots",
                      arguments: JSON.stringify({
                        horizon: "tomorrow",
                        break_minutes: 10,
                        blocks: [
                          { title: "Teoria", duration_minutes: 50 },
                          { title: "Exercícios", duration_minutes: 50 },
                          { title: "Revisão", duration_minutes: 50 },
                        ],
                      }),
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
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('agenda',?1,'calendar','Agenda','{}',0)",
    )
    .bind(user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO agenda_events (id,user_id,source_id,series_id,title,date,start_time,end_time) VALUES ('treino',?1,'agenda','treino','Treino',?2,'12:00','13:00')",
    )
    .bind(user.id, tomorrow)
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "organize três blocos de estudo com pausas para amanhã",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  expect(toolResult).toMatchObject({
    ok: true,
    data: {
      candidates: [
        {
          blocks: [
            { title: "Teoria", start: "07:00", end: "07:50" },
            { title: "Exercícios", start: "08:00", end: "08:50" },
            { title: "Revisão", start: "09:00", end: "09:50" },
          ],
          hard_busy: [{ title: "Treino", start: "12:00", end: "13:00" }],
        },
      ],
    },
  });
});

it("reads the whole Studies plan, including subjects, classes and items outside Today", async () => {
  let toolResult: unknown;
  h = await makeHarness({
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const tool = (input.messages ?? []).findLast((entry) => entry.role === "tool");
        if (tool) {
          toolResult = JSON.parse(tool.content);
          return { choices: [{ message: { content: "Plano lido.", tool_calls: [] } }] };
        }
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "study-read",
                    function: {
                      name: "get_study_plan",
                      arguments: JSON.stringify({ source_id: "faculdade" }),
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
      "INSERT INTO sources (id,user_id,type,title,config_json,position,hidden) VALUES ('faculdade',?1,'planner','Faculdade',?2,0,1)",
    )
    .bind(
      user.id,
      JSON.stringify({
        disciplines: [{ key: "calculo", label: "Cálculo", color: "blue" }],
        classes: [{ id: "aula1", discipline: "calculo", weekday: 1, start: "08:00", end: "09:30", room: "Sala A" }],
      }),
    )
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position) VALUES ('prova','faculdade',?1,'study','Prova 1',?2,0)",
    )
    .bind(user.id, JSON.stringify({ date: "2026-10-21", discipline: "calculo", exam: true }))
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "mostre meu plano de Estudos completo",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  expect(toolResult).toMatchObject({
    ok: true,
    data: {
      source: { title: "Faculdade", hidden: true },
      disciplines: [{ key: "calculo", label: "Cálculo" }],
      classes: [{ discipline: "calculo", weekday: 1, start: "08:00", room: "Sala A" }],
      items: [{ title: "Prova 1", date: "2026-10-21", discipline: "calculo", exam: true }],
      complete: true,
    },
  });
});

it("does not reveal another account's Studies plan", async () => {
  let toolResult: unknown;
  h = await makeHarness({
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const tool = (input.messages ?? []).findLast((entry) => entry.role === "tool");
        if (tool) {
          toolResult = JSON.parse(tool.content);
          return { choices: [{ message: { content: "Não encontrei.", tool_calls: [] } }] };
        }
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "private-study",
                    function: {
                      name: "get_study_plan",
                      arguments: JSON.stringify({ source_id: "privado" }),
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
  const owner = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('privado',?1,'planner','Segredo','{}',0)",
    )
    .bind(owner.id)
    .run();
  await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "mostre o plano privado",
    request_id: crypto.randomUUID(),
  });
  expect(toolResult).toMatchObject({ ok: false, error: "not_found" });
});

it("returns to the model Pomodoro blocks with verifiable duration and breaks", async () => {
  let toolResult: unknown;
  h = await makeHarness({
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const tool = (input.messages ?? []).findLast((entry) => entry.role === "tool");
        if (tool) {
          toolResult = JSON.parse(tool.content);
          return { choices: [{ message: { content: "Plano pronto.", tool_calls: [] } }] };
        }
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "pomodoro",
                    function: {
                      name: "get_study_block_slots",
                      arguments: JSON.stringify({
                        horizon: "tomorrow",
                        blocks: [
                          { title: "Cálculo", pomodoros: 3 },
                          { title: "História", pomodoros: 2 },
                        ],
                        break_minutes: 15,
                      }),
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
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "planeje dois blocos Pomodoro amanhã",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  expect(toolResult).toMatchObject({
    ok: true,
    data: {
      blocks: [
        { title: "Cálculo", duration_minutes: 85 },
        { title: "História", duration_minutes: 55 },
      ],
      candidates: [
        {
          blocks: [
            {
              start: "07:00",
              end: "08:25",
              pomodoro: {
                cycles: 3,
                phases: expect.arrayContaining([{ kind: "focus", start: "07:00", end: "07:25" }]),
              },
            },
            { start: "08:40", end: "09:35", pomodoro: { cycles: 2 } },
          ],
        },
      ],
    },
  });
});

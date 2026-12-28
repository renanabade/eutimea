import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import type { Env } from "../worker/env";
import { capability } from "../worker/assistant/catalog";
import { advanceRun } from "../worker/assistant/runtime";
import { loadRun } from "../worker/assistant/store";
import { datesOutsideReceipt, receiptEntry, receiptMessage } from "../worker/assistant/receipt";

let h: Harness;
afterEach(async () => {
  await h?.dispose();
});
type Call = [string, unknown];
type Messages = { role: string; content: string }[];
// Only the model is scripted; routes, policy, writes and readback are real.
async function setup(rounds: ((messages: Messages) => Call[])[]) {
  let index = 0;
  const ai = {
    run: async (_model: string, input: { messages: Messages }) => {
      const round = rounds[index++];
      if (!round) throw new Error("unexpected_inference");
      return {
        choices: [
          {
            message: {
              content: "",
              tool_calls: round(input.messages).map(([name, args]) => ({
                function: { name, arguments: JSON.stringify(args) },
              })),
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
  const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
  const conversation = (await h.request(user.token, "POST", "/api/assistant/conversations", {})).json.conversation
    .id as string;
  const tasks = (
    await h.request(user.token, "POST", "/api/sources", {
      type: "tasks",
      title: "Tarefas sintéticas",
      category_ids: [],
    })
  ).json.source.id as string;
  const start = async (message: string, document?: unknown) => {
    const started = await h.request(user.token, "POST", "/api/assistant/runs", {
      request_id: crypto.randomUUID(),
      conversation_id: conversation,
      message,
      authorization: "organize",
      ...(document ? { document } : {}),
    });
    expect(started.status).toBe(201);
    return started.json.run.id as string;
  };
  const advance = async (id: string, count = 1) => {
    for (let i = 0; i < count; i++) await advanceRun(env, user.id, id);
  };
  const run = async (id: string) => (await h.request(user.token, "GET", `/api/assistant/runs/${id}`)).json.run;
  const count = () =>
    h.db.prepare("SELECT COUNT(*) n FROM source_items WHERE source_id=?1").bind(tasks).first<number>("n");
  return { user, env, tasks, start, advance, run, count };
}
const plan: Call = ["plan", { steps: [{ id: "s", description: "Organizar" }] }];
const finish = (message: string): Call => ["finish", { message, completed: ["s"], pending: [], question: false }];

describe("assistant confirmation policy", () => {
  it("creates up to three new items directly and Undo removes exactly those", async () => {
    let tasks = "";
    const s = await setup([
      () => [
        plan,
        ...["Um", "Dois", "Três"].map((title): Call => ["create_task", { source_id: tasks, title }]),
        finish("Criei as três tarefas."),
      ],
    ]);
    tasks = s.tasks;
    await capability("create_task")!.execute(
      { source_id: tasks, title: "Já existia" },
      { env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
    );
    const id = await s.start("Crie as tarefas Um, Dois e Três");
    await s.advance(id);
    expect(await s.count()).toBe(4);
    const done = await s.run(id);
    expect(done).toMatchObject({ status: "completed", undo: 3 });
    expect((await h.request(s.user.token, "POST", `/api/assistant/runs/${id}/undo`, {})).json.run).toMatchObject({
      undone: 3,
    });
    expect(
      (
        await h.db.prepare("SELECT title FROM source_items WHERE source_id=?1").bind(tasks).all<{ title: string }>()
      ).results.map((row) => row.title),
    ).toEqual(["Já existia"]);
    expect((await s.run(id)).undo).toBeUndefined();
    expect((await h.request(s.user.token, "POST", `/api/assistant/runs/${id}/undo`, {})).status).toBe(409);
  });

  it("asks before the fourth new item of a request, even across separate calls", async () => {
    let tasks = "";
    const s = await setup([
      () => [
        plan,
        ...["Um", "Dois", "Três", "Quatro"].map((title): Call => ["create_task", { source_id: tasks, title }]),
      ],
    ]);
    tasks = s.tasks;
    const id = await s.start("Crie quatro tarefas");
    await s.advance(id);
    expect(await s.count()).toBe(3);
    expect((await s.run(id)).confirmation).toMatchObject({ capability: "create_task", items: ["Quatro"] });
  });

  it("asks before changing one existing item and before archiving a source", async () => {
    let tasks = "",
      itemId = "";
    const s = await setup([
      () => [plan, ["update_item", { source_id: tasks, item_id: itemId, title: "Feira de sábado" }]],
      () => [plan, ["discover", { names: ["archive_source"] }]],
      () => [["archive_source", { source_id: tasks, archived: true }]],
    ]);
    tasks = s.tasks;
    itemId = (
      (await capability("create_task")!.execute(
        { source_id: tasks, title: "Feira" },
        { env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
      )) as { data: { id: string } }
    ).data.id;
    const rename = await s.start("Mude Feira para Feira de sábado");
    await s.advance(rename);
    expect((await s.run(rename)).confirmation).toMatchObject({ capability: "update_item", items: ["Feira de sábado"] });
    expect(await h.db.prepare("SELECT title FROM source_items WHERE id=?1").bind(itemId).first("title")).toBe("Feira");
    await h.request(s.user.token, "POST", `/api/assistant/runs/${rename}/stop`, {});
    const archive = await s.start("Arquive Tarefas sintéticas");
    await s.advance(archive, 2);
    expect((await s.run(archive)).confirmation).toMatchObject({ capability: "archive_source" });
    expect(
      await h.db.prepare("SELECT archived_at FROM sources WHERE id=?1").bind(tasks).first("archived_at"),
    ).toBeNull();
  });

  it("asks before creating even one item from an attached file", async () => {
    let tasks = "";
    const s = await setup([() => [plan, ["create_task", { source_id: tasks, title: "Entregar relatório" }]]]);
    tasks = s.tasks;
    const id = await s.start("Crie a tarefa do arquivo", {
      name: "lista.txt",
      mime: "text/plain",
      text: "Entregar relatório",
      partial: false,
    });
    await s.advance(id);
    expect((await s.run(id)).confirmation).toMatchObject({ capability: "create_task" });
    expect(await s.count()).toBe(0);
  });

  it("asks which item when the person named a different, similar one", async () => {
    let feedback = "";
    const s = await setup([
      (messages) => {
        const snapshot = JSON.parse(
          messages
            .find((m) => m.content.startsWith("Current Today snapshot"))!
            .content.split("\n")
            .slice(1)
            .join("\n"),
        );
        const wrong = snapshot.routine_items.find((item: { title: string }) => item.title === "Beber 3L de água");
        return [plan, ["complete_item", { source_key: wrong.source_key }]];
      },
      (messages) => {
        feedback = messages.findLast((m) => m.role === "tool")!.content;
        return [["finish", { message: "Qual delas?", completed: [], pending: [], question: true }]];
      },
    ]);
    const rhythm = (
      await h.request(s.user.token, "POST", "/api/sources", {
        type: "rhythm",
        title: "Ritmo sintético",
        category_ids: [],
      })
    ).json.source.id as string;
    await capability("add_rhythm_items")!.execute(
      {
        source_id: rhythm,
        items: [
          { title: "Beber água", moment: "manha" },
          { title: "Beber 3L de água", moment: "tarde" },
        ],
      },
      { env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
    );
    const id = await s.start("marque beber água como feito");
    await s.advance(id, 2);
    expect(JSON.parse(feedback)).toMatchObject({ ok: false, error: "ambiguous_item", named: ["Beber água"] });
    expect(await h.db.prepare("SELECT COUNT(*) n FROM completion_log WHERE source_id=?1").bind(rhythm).first("n")).toBe(
      0,
    );
    expect((await loadRun(s.env, s.user.id, id))!.row.status).toBe("waiting");
  });

  it("answers only with dates the writes really used", async () => {
    let tasks = "";
    // Uma data que nenhuma escrita usou e que nunca é "hoje" nem "amanhã": fixa no calendário, o teste
    // quebrava nos dias vizinhos a ela.
    const far = new Date(Date.now() + 200 * 86_400_000);
    const unused = `${String(far.getUTCDate()).padStart(2, "0")}/${String(far.getUTCMonth() + 1).padStart(2, "0")}`;
    const s = await setup([
      () => [
        plan,
        ["create_task", { source_id: tasks, title: "Prova de Cálculo", date: "2031-10-30" }],
        finish(`Criei a prova em 30/10 e revisões em ${unused} e 20/11.`),
      ],
      () => [finish(`Criei a prova em 30/10 e revisões em ${unused}.`)],
    ]);
    tasks = s.tasks;
    const id = await s.start("Anote a prova de Cálculo dia 30/10");
    await s.advance(id, 2);
    const done = await s.run(id);
    expect(done.status).toBe("completed");
    expect(done.message).not.toContain(unused);
    expect(done.message).toContain("Prova de Cálculo · 30/10");
  });

  it("finds dates outside a receipt in either day/month order", () => {
    const receipt = [
      receiptEntry(
        { title: "Revisão", date: "2031-10-30" },
        { ok: true, data: { created_at: "2031-10-28T10:00:00Z" } },
      ),
    ];
    expect(receipt[0]!.dates).toEqual(["2031-10-30", "2031-10-28"]);
    expect(datesOutsideReceipt("Revisão em 30/10.", receipt, "", "2031-10-28")).toEqual([]);
    expect(datesOutsideReceipt("Review on 10/30.", receipt, "", "2031-10-28")).toEqual([]);
    expect(
      datesOutsideReceipt("Revisões em 30/10 e 08/11, como você pediu para 15/11.", receipt, "até 15/11", "2031-10-28"),
    ).toEqual(["08/11"]);
    expect(receiptMessage("pt-BR", receipt)).toBe("Isto foi registrado:\n- Revisão · 30/10, 28/10");
  });
});

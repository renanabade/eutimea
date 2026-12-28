import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import type { Env } from "../worker/env";
import { capability } from "../worker/assistant/catalog";
import { advanceRun, cleanAnswer } from "../worker/assistant/runtime";
import { createSourceCommand } from "../worker/sources/commands";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});
type Messages = { role: string; name?: string; content: string }[];
type Input = { messages: Messages; tools: { function: { name: string } }[] };
async function setup(run: (input: Input) => unknown, extra: Record<string, string> = {}) {
  const ai = { run: async (_model: string, input: Input) => run(input) };
  h = await makeHarness({ ASSISTANT_V2: "1", AI: ai, ...extra });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), user.id)
    .run();
  const env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000", ...extra } as unknown as Env;
  const conversation = (await h.request(user.token, "POST", "/api/assistant/conversations", {})).json.conversation
    .id as string;
  const start = async (message: string) =>
    (
      await h.request(user.token, "POST", "/api/assistant/runs", {
        request_id: crypto.randomUUID(),
        conversation_id: conversation,
        message,
        authorization: "organize",
      })
    ).json.run.id as string;
  return { user, env, start };
}
const reply = (...calls: [string, unknown][]) => ({
  choices: [
    {
      message: {
        content: "",
        tool_calls: calls.map(([name, args]) => ({ function: { name, arguments: JSON.stringify(args) } })),
      },
    },
  ],
});
const finish = (message: string) => reply(["finish", { message, completed: [], pending: [], question: false }]);

describe("assistant answers, web pages and reading", () => {
  it("keeps web search out of the tools and the prompt unless the operator turns it on", async () => {
    let seen: Input | undefined;
    const s = await setup((input) => {
      seen = input;
      return finish("Pronto.");
    });
    await advanceRun(s.env, s.user.id, await s.start("Pesquise sobre revisão espaçada"));
    expect(seen!.tools.map((tool) => tool.function.name)).not.toContain("search_web");
    expect(seen!.messages[0]!.content).not.toContain("search_web");
    expect(
      (await h.request(s.user.token, "GET", "/api/assistant/capabilities")).json.capabilities.map(
        (entry: { name: string }) => entry.name,
      ),
    ).not.toContain("search_web");
  });

  it("opens only a link the person pasted, refusing one the model built", async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response("<html><title>Edital</title><main><p>Inscrições até sexta.</p></main></html>", {
          headers: { "content-type": "text/html" },
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const results: unknown[] = [];
    let round = 0;
    const s = await setup((input) => {
      const tool = input.messages.findLast((message) => message.role === "tool" && message.name === "read_web_page");
      if (tool && results.length < round - 1) results.push(JSON.parse(tool.content));
      round++;
      if (round === 1) return reply(["discover", { names: ["read_web_page"] }]);
      if (round === 2) return reply(["read_web_page", { url: "https://www.example.edu/invented" }]);
      if (round === 3) return reply(["read_web_page", { url: "https://www.example.edu/edital" }]);
      return finish("Li o edital.");
    });
    const id = await s.start("Leia https://www.example.edu/edital e me diga o prazo.");
    for (let i = 0; i < 4; i++) await advanceRun(s.env, s.user.id, id);
    expect(results[0]).toMatchObject({ ok: false, error: "url_not_from_person" });
    expect(results[1]).toMatchObject({ ok: true, data: { url: "https://www.example.edu/edital" } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("never shows internal paths or escaped quotes", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const titles = new Map([[id, "Faculdade"]]);
    expect(cleanAnswer(`Salvei em /source/${id}. Veja [Faculdade](/source/${id}). Disse \\"ok\\".`, titles)).toBe(
      `Salvei em Faculdade. Veja [Faculdade](/source/${id}). Disse "ok".`,
    );
    expect(cleanAnswer(`Criei em /source/${crypto.randomUUID()} hoje.`, new Map())).toBe("Criei em hoje.");
  });

  it("gives the model only the current profile name", async () => {
    let context = "";
    const s = await setup((input) => {
      context = input.messages.find((message) => message.content.startsWith("Authorization: "))!.content;
      return finish("Pronto.");
    });
    await h.db.prepare("UPDATE users SET display_name='Nome Atual' WHERE id=?1").bind(s.user.id).run();
    await advanceRun(s.env, s.user.id, await s.start("Oi"));
    expect(context).toContain(`Person's profile name: "Nome Atual"`);
  });

  it("reads a task's due date in search results", async () => {
    const s = await setup(() => finish("Pronto."));
    const tasks = (
      await h.request(s.user.token, "POST", "/api/sources", {
        type: "tasks",
        title: "Tarefas sintéticas",
        category_ids: [],
      })
    ).json.source.id as string;
    await capability("create_task")!.execute(
      { source_id: tasks, title: "Entregar trabalho", date: "2031-10-30" },
      { env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
    );
    const found = (await capability("search_user_items")!.execute(
      { query: "entregar" },
      { env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" },
    )) as { data: { results: { title: string; date?: string }[] } };
    expect(found.data.results).toEqual([expect.objectContaining({ title: "Entregar trabalho", date: "2031-10-30" })]);
  });

  it("creates the plan's discipline in Studies and keeps the existing ones", async () => {
    const s = await setup(() => finish("Pronto."));
    const created = await createSourceCommand(s.env, s.user.id, { type: "planner", title: "Semestre sintético" });
    if (!created.ok) throw new Error("setup");
    const context = { env: s.env, userId: s.user.id, effectId: crypto.randomUUID(), timezone: "UTC" };
    expect(
      (
        (await capability("upsert_study_plan")!.execute(
          { source_id: created.sourceId, disciplines: [{ code: "Física" }] },
          context,
        )) as { ok: boolean }
      ).ok,
    ).toBe(true);
    const schedule = (await capability("study_schedule")!.execute(
      {
        source_id: created.sourceId,
        items: [
          { title: "Lista 1", date: "2031-10-01", discipline: "Cálculo II" },
          { title: "Lista 2", date: "2031-10-02", discipline: "física" },
        ],
      },
      { ...context, effectId: crypto.randomUUID() },
    )) as { ok: boolean };
    expect(schedule.ok).toBe(true);
    const plan = (await capability("get_study_plan")!.execute(
      { source_id: created.sourceId },
      { ...context, effectId: crypto.randomUUID() },
    )) as { data: { disciplines: { key: string; label: string }[]; items: { title: string; discipline: string }[] } };
    expect(plan.data.disciplines.map((discipline) => discipline.label).sort()).toEqual(["Cálculo II", "Física"]);
    const keyOf = new Map(plan.data.disciplines.map((discipline) => [discipline.label, discipline.key]));
    expect(plan.data.items.map((item) => [item.title, item.discipline])).toEqual([
      ["Lista 1", keyOf.get("Cálculo II")],
      ["Lista 2", keyOf.get("Física")],
    ]);
  });
});

import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness, user: Awaited<ReturnType<Harness["createUser"]>>;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
  user = await h.createUser("Reading owner");
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), user.id)
    .run();
});
afterAll(async () => {
  await h?.dispose();
});
async function chat(requestId = crypto.randomUUID()) {
  let round = 0,
    seen: any;
  const response = await h.requestWithEnv(
    {
      AI: {
        run: async (_model: string, input: { messages: Array<{ role: string; content: string }> }) => {
          if (++round === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "reading",
                        function: {
                          name: "create_reading_list",
                          arguments: JSON.stringify({
                            title: "Leituras privadas",
                            books: [" Sapiens ", "Sapiens", "Dom Casmurro"],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          const message = input.messages.find((m) => m.role === "tool");
          if (message) seen = JSON.parse(message.content);
          return { choices: [{ message: { content: "Pedido processado.", tool_calls: [] } }] };
        },
      },
    },
    user.token,
    "POST",
    "/api/assistant/chat",
    {
      message: "Crie uma lista de leitura chamada Leituras privadas com Sapiens e Dom Casmurro",
      request_id: requestId,
    },
  );
  return { response, seen };
}
async function snapshot() {
  return Promise.all([
    h.db
      .prepare("SELECT * FROM sources WHERE user_id=?1 ORDER BY id")
      .bind(user.id)
      .all()
      .then((r) => r.results),
    h.db
      .prepare("SELECT * FROM source_items WHERE user_id=?1 ORDER BY id")
      .bind(user.id)
      .all()
      .then((r) => r.results),
    h.db
      .prepare("SELECT * FROM assistant_mutations WHERE user_id=?1 ORDER BY resource_id")
      .bind(user.id)
      .all()
      .then((r) => r.results),
  ]);
}
describe("reading list creation through the real chat", () => {
  it("preserves encrypted content, normalized order, scenario, position and deduplication", async () => {
    await h.db
      .prepare("INSERT INTO scenarios(id,user_id,name,position) VALUES('reading-scenario',?1,'Reading',0)")
      .bind(user.id)
      .run();
    await h.db.prepare("UPDATE users SET active_scenario_id='reading-scenario' WHERE id=?1").bind(user.id).run();
    await h.db
      .prepare("INSERT INTO sources(id,user_id,type,title,position) VALUES('reading-neighbor',?1,'list','Neighbor',8)")
      .bind(user.id)
      .run();
    const requestId = crypto.randomUUID(),
      created = await chat(requestId);
    expect(created.response.status).toBe(200);
    expect(created.seen).toMatchObject({ ok: true, data: { created: true, books_added: 2 } });
    const id = created.seen.data.id;
    expect(
      await h.db.prepare("SELECT title,enc,scenario_id,position FROM sources WHERE id=?1").bind(id).first(),
    ).toEqual({ title: "", enc: 1, scenario_id: "reading-scenario", position: 9 });
    const rows = await h.db
      .prepare("SELECT title,enc,created_by,position FROM source_items WHERE source_id=?1 ORDER BY position")
      .bind(id)
      .all();
    expect(rows.results).toEqual([0, 1].map((position) => ({ title: "", enc: 1, created_by: user.id, position })));
    const read = await h.request(user.token, "GET", "/api/sources?include_retired=1");
    const source = read.json.sources.find((s: any) => s.id === id);
    expect(source.title).toBe("Leituras privadas");
    expect(source.config).toEqual({ occurrence_granularity: "identity" });
    expect(source.items.map((i: any) => i.title)).toEqual(["Sapiens", "Dom Casmurro"]);
    const before = await snapshot();
    expect((await chat(requestId)).response.status).toBe(200);
    expect(await snapshot()).toEqual(before);
  });

  it.each(["source_items", "assistant_mutations"])(
    "rolls back the source, books and receipt when %s fails, then retries",
    async (table) => {
      const before = await snapshot(),
        requestId = crypto.randomUUID();
      await h.db
        .prepare(
          `CREATE TRIGGER fail_reading_write BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic reading failure'); END`,
        )
        .run();
      try {
        expect((await chat(requestId)).response.status).toBe(503);
        expect(await snapshot()).toEqual(before);
      } finally {
        await h.db.prepare("DROP TRIGGER fail_reading_write").run();
      }
      const retried = await chat(requestId);
      expect(retried.seen).toMatchObject({ ok: true, data: { created: true, books_added: 2 } });
      expect(
        (
          await h.db
            .prepare("SELECT COUNT(*) AS n FROM assistant_mutations WHERE resource_id=?1")
            .bind(retried.seen.data.id)
            .first()
        )?.n,
      ).toBe(1);
    },
  );

  it("uses the shared source quota without leaving books or a receipt", async () => {
    await h.db
      .prepare(
        "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<200) INSERT INTO sources(id,user_id,type,title,position) SELECT 'quota-source-' || x,?1,'list','Quota fixture',x FROM n",
      )
      .bind(user.id)
      .run();
    const before = await snapshot();
    const denied = await chat();
    expect(denied.seen).toMatchObject({ ok: false, error: "limit_reached" });
    expect(await snapshot()).toEqual(before);
  });
});

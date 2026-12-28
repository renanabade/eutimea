import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
let h: Harness;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
});
afterAll(async () => {
  await h?.dispose();
});
async function fixture(tool: string, existing: boolean) {
  const user = await h.createUser("Structure owner");
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), user.id)
    .run();
  const sourceId = existing
    ? ((
        await h.request(user.token, "POST", "/api/sources", {
          type: tool === "upsert_study_plan" ? "planner" : "timetable",
          title: "Existing",
        })
      ).json.source.id as string)
    : undefined;
  const args =
    tool === "upsert_study_plan"
      ? {
          source_id: sourceId,
          disciplines: [{ code: "Biologia", name: "Biologia" }],
          classes: [{ discipline: "Biologia", weekday: 1, start: "08:00", end: "09:00" }],
          items: [{ title: "Prova", date: "2026-09-20", discipline: "Biologia", exam: true }],
        }
      : { source_id: sourceId, slots: [{ label: "PlantÃƒÆ’Ã‚Â£o", weekday: 1, start: "08:00", end: "09:00" }] };
  return { user, sourceId, args, tool };
}
async function chat(f: Awaited<ReturnType<typeof fixture>>, requestId = crypto.randomUUID(), db?: unknown) {
  let round = 0,
    seen: any;
  const response = await h.requestWithEnv(
    {
      ...(db ? { DB: db } : {}),
      AI: {
        run: async (_model: string, input: { messages: Array<{ role: string; content: string }> }) => {
          if (++round === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "package", function: { name: f.tool, arguments: JSON.stringify(f.args) } }],
                  },
                },
              ],
            };
          const m = input.messages.find((m) => m.role === "tool");
          if (m) seen = JSON.parse(m.content);
          return { choices: [{ message: { content: "Pedido processado.", tool_calls: [] } }] };
        },
      },
    },
    f.user.token,
    "POST",
    "/api/assistant/chat",
    {
      message:
        f.tool === "upsert_study_plan"
          ? "Cadastre Biologia, aula segunda ÃƒÆ’Ã‚Â s 08:00 e a prova em 20/09/2026 nos Estudos"
          : "Cadastre PlantÃƒÆ’Ã‚Â£o segunda das 08:00 ÃƒÆ’Ã‚Â s 09:00 na Grade",
      request_id: requestId,
    },
  );
  return { response, seen };
}
async function snapshot(userId: string) {
  return Promise.all(
    ["sources", "source_items", "assistant_mutations"].map((t) =>
      h.db
        .prepare(`SELECT * FROM ${t} WHERE user_id=?1 ORDER BY rowid`)
        .bind(userId)
        .all()
        .then((r) => r.results),
    ),
  );
}
describe("atomic structure packages", () => {
  it.each([
    ["upsert_study_plan", false],
    ["upsert_study_plan", true],
    ["upsert_timetable_slots", false],
    ["upsert_timetable_slots", true],
  ] as const)("rolls back %s (existing=%s) on receipt failure and retries exactly once", async (tool, existing) => {
    const f = await fixture(tool, existing),
      before = await snapshot(f.user.id),
      requestId = crypto.randomUUID();
    await h.db
      .prepare(
        "CREATE TRIGGER fail_structure_receipt BEFORE INSERT ON assistant_mutations BEGIN SELECT RAISE(ABORT,'synthetic receipt failure'); END",
      )
      .run();
    try {
      expect((await chat(f, requestId)).response.status).toBe(503);
      expect(await snapshot(f.user.id)).toEqual(before);
    } finally {
      await h.db.prepare("DROP TRIGGER fail_structure_receipt").run();
    }
    const retried = await chat(f, requestId);
    expect(retried.seen).toMatchObject({ ok: true });
    const after = await snapshot(f.user.id);
    expect(after[0]).toHaveLength(1);
    expect(after[1]).toHaveLength(tool === "upsert_study_plan" ? 1 : 0);
    expect(after[2]).toHaveLength(1);
    expect((await chat(f, requestId)).response.status).toBe(200);
    expect(await snapshot(f.user.id)).toEqual(after);
  });
  it("rolls back the study config when an item fails", async () => {
    const f = await fixture("upsert_study_plan", true),
      before = await snapshot(f.user.id);
    await h.db
      .prepare(
        "CREATE TRIGGER fail_structure_item BEFORE INSERT ON source_items BEGIN SELECT RAISE(ABORT,'synthetic item failure'); END",
      )
      .run();
    try {
      expect((await chat(f)).response.status).toBe(503);
      expect(await snapshot(f.user.id)).toEqual(before);
    } finally {
      await h.db.prepare("DROP TRIGGER fail_structure_item").run();
    }
  });
  it.each([
    ["upsert_study_plan", false],
    ["upsert_study_plan", true],
    ["upsert_timetable_slots", false],
    ["upsert_timetable_slots", true],
  ] as const)("guards all writes for %s (continuous conflict=%s)", async (tool, continuous) => {
    const f = await fixture(tool, true);
    let batches = 0,
      edits = 0;
    const db = {
      prepare: h.db.prepare.bind(h.db),
      batch: async (statements: any[]) => {
        batches++;
        if (continuous || edits === 0) {
          edits++;
          await h.db
            .prepare(
              "UPDATE sources SET config_json=json_set(config_json,'$.external_revision',?1),config_version=config_version+1 WHERE id=?2",
            )
            .bind(edits, f.sourceId)
            .run();
        }
        return h.db.batch(statements);
      },
    };
    const result = await chat(f, crypto.randomUUID(), db);
    const state = await snapshot(f.user.id);
    if (continuous) {
      expect(result.seen).toMatchObject({ ok: false, error: "conflict" });
      expect(batches).toBe(tool === "upsert_study_plan" ? 4 : 3);
      expect(state[1]).toHaveLength(0);
      expect(state[2]).toHaveLength(0);
    } else {
      expect(result.seen).toMatchObject({ ok: true });
      expect(batches).toBe(2);
      expect(state[1]).toHaveLength(tool === "upsert_study_plan" ? 1 : 0);
      expect(state[2]).toHaveLength(1);
    }
    expect(JSON.parse(String(state[0]![0]!.config_json)).external_revision).toBe(edits);
  });
  it("does not change study config or receipt when the item quota is exhausted", async () => {
    const f = await fixture("upsert_study_plan", true);
    await h.db
      .prepare(
        "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<500) INSERT INTO source_items(id,source_id,user_id,title,position) SELECT ?1 || '-' || x,?1,?2,'Quota',x FROM n",
      )
      .bind(f.sourceId, f.user.id)
      .run();
    const before = await snapshot(f.user.id);
    expect((await chat(f)).seen).toMatchObject({ ok: false, error: "limit_reached" });
    expect(await snapshot(f.user.id)).toEqual(before);
  });
  it("rolls back items and receipt if the final config UPDATE fails", async () => {
    const f = await fixture("upsert_study_plan", true),
      before = await snapshot(f.user.id);
    await h.db
      .prepare(
        `CREATE TRIGGER fail_structure_config BEFORE UPDATE ON sources WHEN OLD.id='${f.sourceId}' BEGIN SELECT RAISE(ABORT,'synthetic config failure'); END`,
      )
      .run();
    try {
      expect((await chat(f)).response.status).toBe(503);
      expect(await snapshot(f.user.id)).toEqual(before);
    } finally {
      await h.db.prepare("DROP TRIGGER fail_structure_config").run();
    }
  });

  it("commits an items-only study package with one version advance and no invented classes", async () => {
    const f = await fixture("upsert_study_plan", true);
    f.args = {
      source_id: f.sourceId,
      disciplines: [],
      classes: [],
      items: [{ title: "Prova", date: "2026-09-20", exam: true }],
    } as typeof f.args;
    expect((await chat(f)).seen).toMatchObject({ ok: true });
    const state = await snapshot(f.user.id);
    expect(state[0]![0]!.config_version).toBe(1);
    expect(JSON.parse(String(state[0]![0]!.config_json)).classes ?? []).toEqual([]);
    expect(state[1]).toHaveLength(1);
    expect(state[2]).toHaveLength(1);
  });
});

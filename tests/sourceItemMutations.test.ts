import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { deleteSourceItem, prepareSourceItemUpdate } from "../worker/sources/items";
import type { Env } from "../worker/env";

const CONTENT_KEK = randomBytes(32).toString("base64");
let h: Harness, env: Env, owner: TestUser, member: TestUser, outsider: TestUser;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK });
  env = { DB: h.db, CONTENT_KEK } as Env;
  owner = await h.createUser("Owner");
  member = await h.createUser("Member");
  outsider = await h.createUser("Outsider");
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), member.id)
    .run();
});
afterAll(async () => {
  await h?.dispose();
});

async function fixture() {
  const sourceId = crypto.randomUUID();
  await h.db
    .prepare(
      "INSERT INTO sources(id,user_id,type,title,config_json,position) VALUES(?1,?2,'tasks','Synthetic tasks','{}',0)",
    )
    .bind(sourceId, owner.id)
    .run();
  await h.db.prepare("INSERT INTO source_members(source_id,user_id) VALUES(?1,?2)").bind(sourceId, member.id).run();
  const created = await h.request(member.token, "POST", `/api/sources/${sourceId}/items`, {
    title: "Original title",
    kind: "task",
    payload: { date: "2026-09-06", note: "Private note", state: "active", custom: { keep: true } },
    assignee_id: member.id,
  });
  expect(created.status).toBe(201);
  const itemId = created.json.item.id as string;
  await h.request(owner.token, "PATCH", `/api/sources/${sourceId}/items/${itemId}`, { hidden: true, position: 7 });
  return { sourceId, itemId, path: `/api/sources/${sourceId}/items/${itemId}` };
}
const stored = (id: string) => h.db.prepare("SELECT * FROM source_items WHERE id=?1").bind(id).first();
async function item(sourceId: string, itemId: string) {
  const result = await h.request(owner.token, "GET", "/api/sources");
  return result.json.sources
    .find((source: any) => source.id === sourceId)
    .items.find((entry: any) => entry.id === itemId);
}

async function chatUpdate(sourceId: string, itemId: string, date?: string) {
  let round = 0,
    seen: unknown;
  const result = await h.requestWithEnv(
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
                        id: "edit",
                        function: {
                          name: "update_item",
                          arguments: JSON.stringify({ source_id: sourceId, item_id: itemId, date }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          const toolMessage = input.messages.find((message) => message.role === "tool");
          if (toolMessage) seen = JSON.parse(toolMessage.content);
          return { choices: [{ message: { content: "Pedido processado.", tool_calls: [] } }] };
        },
      },
    },
    member.token,
    "POST",
    "/api/assistant/chat",
    {
      message: `mude a data da tarefa Original title para ${date ?? "2026-09-12"}`,
      request_id: crypto.randomUUID(),
    },
  );
  expect(result.status).toBe(200);
  return { result: result.json, seen };
}

describe("shared source item mutations", () => {
  it("updates only the date through the chat with owner encryption and a real receipt", async () => {
    const f = await fixture();
    const { result, seen } = await chatUpdate(f.sourceId, f.itemId, "2026-09-12");
    expect(seen).toEqual({
      ok: true,
      data: { id: f.itemId, updated: true },
      effect: { capability: "update_item", resource: { id: f.itemId, updated: true } },
    });
    expect(result.receipt).toMatchObject({ outcome: "complete", requested: 1, succeeded: 1, failed: 0 });
    expect(await item(f.sourceId, f.itemId)).toMatchObject({
      title: "Original title",
      user_id: owner.id,
      created_by: member.id,
      assignee_id: member.id,
      payload: { date: "2026-09-12", note: "Private note", state: "active", custom: { keep: true } },
    });
    expect(await stored(f.itemId)).toMatchObject({ enc: 1, title: "" });
  });

  it("reports an empty chat edit as unchanged and a missing item as an error", async () => {
    const f = await fixture(),
      before = await stored(f.itemId);
    expect((await chatUpdate(f.sourceId, f.itemId)).seen).toEqual({
      ok: true,
      data: { id: f.itemId, updated: false },
      effect: { capability: "update_item", resource: { id: f.itemId, updated: false } },
    });
    expect(await stored(f.itemId)).toEqual(before);
    expect((await chatUpdate(f.sourceId, "missing")).seen).toEqual({ ok: false, error: "not_found" });
  });

  it("merges a date into an encrypted member-created item; API payload still replaces", async () => {
    const f = await fixture();
    const prepared = await prepareSourceItemUpdate(env, member.id, f.sourceId, f.itemId, {
      title: "Revised title",
      date: "2026-09-10",
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error(prepared.error);
    await h.db.batch(prepared.statements);
    const expected = {
      id: f.itemId,
      user_id: owner.id,
      created_by: member.id,
      assignee_id: member.id,
      kind: "task",
      hidden: true,
      position: 7,
      title: "Revised title",
      payload: { date: "2026-09-10", note: "Private note", state: "active", custom: { keep: true } },
    };
    expect(prepared.effects[0]).toEqual({ ...expected, source_id: f.sourceId });
    expect(await item(f.sourceId, f.itemId)).toMatchObject(expected);
    const raw = await stored(f.itemId);
    expect(raw).toMatchObject({ enc: 1, title: "", user_id: owner.id, created_by: member.id });
    expect(raw!.title_enc).toBeTruthy();
    expect(raw!.payload_enc).toBeTruthy();
    expect(JSON.stringify(raw)).not.toContain("Private note");
    const replacement = await h.request(member.token, "PATCH", f.path, { payload: { date: "2026-09-11" } });
    expect(replacement.status).toBe(200);
    expect(replacement.json.item.payload).toEqual({ date: "2026-09-11" });
    expect((await item(f.sourceId, f.itemId)).payload).toEqual({ date: "2026-09-11" });
  });

  it("checks access and existence before a chat no-op, without reciphering or touching timestamps", async () => {
    const f = await fixture();
    await h.db.prepare("UPDATE source_items SET updated_at='2000-01-01 00:00:00' WHERE id=?1").bind(f.itemId).run();
    const before = await stored(f.itemId);
    expect(
      await prepareSourceItemUpdate(
        env,
        member.id,
        f.sourceId,
        f.itemId,
        { title: undefined, date: undefined },
        { skipEmpty: true },
      ),
    ).toEqual({ ok: true, statements: [], effects: [] });
    expect(await stored(f.itemId)).toEqual(before);
    for (const [actor, sid, iid] of [
      [outsider.id, f.sourceId, f.itemId],
      [owner.id, f.sourceId, "missing"],
      [owner.id, "missing", f.itemId],
    ]) {
      expect(await prepareSourceItemUpdate(env, actor!, sid!, iid!, {}, { skipEmpty: true })).toEqual({
        ok: false,
        error: "not_found",
      });
    }
    const api = await h.request(member.token, "PATCH", f.path, {});
    expect(api.status).toBe(200);
    expect((await stored(f.itemId))!.updated_at).not.toBe(before!.updated_at);
    expect((await stored(f.itemId))!.title_enc).toBe(before!.title_enc);
  });

  it("rejects strangers, mismatched sources and removed members in both operations", async () => {
    const f = await fixture(),
      other = await fixture();
    const before = await stored(f.itemId);
    await h.db
      .prepare("DELETE FROM source_members WHERE source_id=?1 AND user_id=?2")
      .bind(f.sourceId, member.id)
      .run();
    for (const [actor, sid] of [
      [outsider, f.sourceId],
      [member, f.sourceId],
      [owner, other.sourceId],
    ]) {
      expect(await prepareSourceItemUpdate(env, actor!.id, sid!, f.itemId, { date: "2026-09-20" })).toEqual({
        ok: false,
        error: "not_found",
      });
      expect(await deleteSourceItem(h.db, actor!.id, sid!, f.itemId)).toEqual({ ok: false, error: "not_found" });
      for (const method of ["PATCH", "DELETE"]) {
        const response = await h.request(
          actor!.token,
          method,
          `/api/sources/${sid}/items/${f.itemId}`,
          method === "PATCH" ? { title: "Denied" } : undefined,
        );
        expect(response.status).toBe(404);
        expect(response.json).toEqual({ error: "not_found" });
      }
    }
    expect(await stored(f.itemId)).toEqual(before);
  });

  it("deletes only the selected item, cascades assignment and preserves completion history", async () => {
    const f = await fixture(),
      kept = await fixture();
    const key = `${f.sourceId}|${f.itemId}|${f.itemId}`;
    expect(
      (await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);
    expect(await deleteSourceItem(h.db, member.id, f.sourceId, f.itemId)).toEqual({ ok: true });
    expect(await stored(f.itemId)).toBeNull();
    expect(await stored(kept.itemId)).not.toBeNull();
    expect(
      await h.db.prepare("SELECT 1 FROM source_item_assignees WHERE item_id=?1").bind(f.itemId).first(),
    ).toBeNull();
    expect(await h.db.prepare("SELECT done,user_id FROM completion_log WHERE source_key=?1").bind(key).first()).toEqual(
      { done: 1, user_id: member.id },
    );
    expect(await deleteSourceItem(h.db, owner.id, f.sourceId, f.itemId)).toEqual({ ok: false, error: "not_found" });
    const api = await h.request(member.token, "DELETE", kept.path);
    expect(api.status).toBe(200);
    expect(api.json).toEqual({ deleted: true });
  });

  it("rolls back the item update if assigning its participant fails", async () => {
    const f = await fixture(),
      before = await stored(f.itemId);
    const prepared = await prepareSourceItemUpdate(env, owner.id, f.sourceId, f.itemId, {
      title: "Must roll back",
      assignee_id: owner.id,
    });
    if (!prepared.ok) throw new Error(prepared.error);
    await h.db
      .prepare(
        "CREATE TRIGGER source_item_assignment_failure BEFORE UPDATE ON source_item_assignees BEGIN SELECT RAISE(ABORT, 'source_item_assignment_failure'); END",
      )
      .run();
    try {
      await expect(h.db.batch(prepared.statements)).rejects.toThrow(/source_item_assignment_failure/);
      expect(await stored(f.itemId)).toEqual(before);
      expect((await item(f.sourceId, f.itemId)).assignee_id).toBe(member.id);
    } finally {
      await h.db.prepare("DROP TRIGGER source_item_assignment_failure").run();
    }
  });
});

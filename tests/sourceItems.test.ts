import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../worker/sources/items";
import type { Env } from "../worker/env";

let h: Harness;
afterEach(async () => {
  await h?.dispose();
});

function env(): Env {
  return { DB: h.db } as Env;
}

describe("source item domain operations", () => {
  it("prepares a shared-source batch with owner and actor kept distinct", async () => {
    h = await makeHarness();
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Membro");
    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm',?1,'rhythm','Ritmo','{}',0)",
        )
        .bind(owner.id),
      h.db.prepare("INSERT INTO source_members (source_id,user_id,role) VALUES ('rhythm',?1,'editor')").bind(member.id),
    ]);

    const prepared = await prepareSourceItemCreateBatch(env(), member.id, "rhythm", [
      { title: "Praticar violão", kind: "item", payload: { moment: "manha" } },
      { title: "Praticar violão", kind: "item", payload: { moment: "noite" } },
    ]);

    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await h.db.batch(prepared.statements);
    const rows = await h.db
      .prepare(
        "SELECT user_id,created_by,payload_json,position FROM source_items WHERE source_id='rhythm' ORDER BY position",
      )
      .all<{ user_id: string; created_by: string; payload_json: string; position: number }>();
    expect(rows.results.map((row) => ({ ...row, payload_json: JSON.parse(row.payload_json) }))).toEqual([
      { user_id: owner.id, created_by: member.id, payload_json: { moment: "manha" }, position: 0 },
      { user_id: owner.id, created_by: member.id, payload_json: { moment: "noite" }, position: 1 },
    ]);
  });

  it("prepares an update that preserves encrypted row ownership and returns the new item", async () => {
    h = await makeHarness();
    const user = await h.createUser();
    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm',?1,'rhythm','Ritmo','{}',0)",
        )
        .bind(user.id),
      h.db
        .prepare(
          "INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by) VALUES ('item','rhythm',?1,'item','Praticar violão','{\"moment\":\"manha\",\"time\":\"08:00\"}',0,?1)",
        )
        .bind(user.id),
    ]);

    const prepared = await prepareSourceItemUpdate(env(), user.id, "rhythm", "item", {
      title: "Tocar violão",
      payload: { moment: "tarde", time: "08:00" },
    });

    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await h.db.batch(prepared.statements);
    const row = await h.db
      .prepare("SELECT user_id,title,payload_json FROM source_items WHERE id='item'")
      .first<{ user_id: string; title: string; payload_json: string }>();
    expect(row).toEqual({
      user_id: user.id,
      title: "Tocar violão",
      payload_json: JSON.stringify({ moment: "tarde", time: "08:00" }),
    });
    expect(prepared.effects[0]).toMatchObject({
      id: "item",
      title: "Tocar violão",
      payload: { moment: "tarde", time: "08:00" },
    });
  });

  it("keeps the HTTP create and update route behavior after extraction", async () => {
    h = await makeHarness();
    const user = await h.createUser();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('rhythm',?1,'rhythm','Ritmo','{}',0)",
      )
      .bind(user.id)
      .run();

    const created = await h.request<{ item: { id: string; title: string; payload: Record<string, unknown> } }>(
      user.token,
      "POST",
      "/api/sources/rhythm/items",
      {
        title: "Praticar violão",
        kind: "item",
        payload: { moment: "manha" },
      },
    );
    expect(created.status).toBe(201);
    expect(created.json.item).toMatchObject({ title: "Praticar violão", payload: { moment: "manha" } });

    const updated = await h.request<{ item: { title: string; payload: Record<string, unknown> } }>(
      user.token,
      "PATCH",
      `/api/sources/rhythm/items/${created.json.item.id}`,
      {
        payload: { moment: "tarde" },
      },
    );
    expect(updated.status).toBe(200);
    expect(updated.json.item).toMatchObject({ title: "Praticar violão", payload: { moment: "tarde" } });
  });
});

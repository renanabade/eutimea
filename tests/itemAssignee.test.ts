import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

describe("optional assignee per item", () => {
  it("accepts only participants and clears the assignment when someone leaves", async () => {
    const owner = await h.createUser("Dona");
    const member = await h.createUser("Bia");
    const stranger = await h.createUser("Fora");
    const source = await h.request(owner.token, "POST", "/api/sources", { type: "tasks", title: "Tarefas" });
    const sourceId = source.json.source.id as string;
    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`, {});
    await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {});

    const invalid = await h.request(owner.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Não pode",
      kind: "task",
      assignee_id: stranger.id,
    });
    expect(invalid.status).toBe(422);
    expect(invalid.json.error).toBe("invalid_assignee");

    const created = await h.request(owner.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Buscar remédio",
      kind: "task",
      payload: { state: "active" },
      assignee_id: member.id,
    });
    expect(created.status).toBe(201);
    expect(created.json.item.assignee_id).toBe(member.id);
    const itemId = created.json.item.id as string;

    for (const token of [owner.token, member.token]) {
      const sources = await h.request(token, "GET", "/api/sources");
      const item = sources.json.sources
        .find((entry: any) => entry.id === sourceId)
        .items.find((entry: any) => entry.id === itemId);
      expect(item.assignee_id).toBe(member.id);
    }

    const cleared = await h.request(member.token, "PATCH", `/api/sources/${sourceId}/items/${itemId}`, {
      assignee_id: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json.item.assignee_id).toBeNull();
    await h.request(owner.token, "PATCH", `/api/sources/${sourceId}/items/${itemId}`, {
      assignee_id: member.id,
    });

    expect((await h.request(owner.token, "DELETE", `/api/sources/${sourceId}/members/${member.id}`)).status).toBe(200);
    const assignment = await h.db
      .prepare("SELECT 1 FROM source_item_assignees WHERE item_id = ?1")
      .bind(itemId)
      .first();
    expect(assignment).toBeNull();
  });
});

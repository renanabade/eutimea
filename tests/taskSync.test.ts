import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
let owner: TestUser;

beforeAll(async () => {
  h = await makeHarness();
  owner = await h.createUser("Dona das tarefas");
});

afterAll(async () => {
  await h?.dispose();
});

describe("offline sync of Tasks and Today", () => {
  it("delivers only task sources with items and completions in one versioned snapshot", async () => {
    const tasks = await h.request(owner.token, "POST", "/api/sources", {
      type: "tasks",
      title: "Tarefas",
      config: { sections: [{ id: "inbox", label: "Entrada" }] },
      category_ids: [],
    });
    const list = await h.request(owner.token, "POST", "/api/sources", {
      type: "list",
      title: "Lista comum",
      category_ids: [],
    });
    const item = await h.request(owner.token, "POST", `/api/sources/${tasks.json.source.id}/items`, {
      title: "Comprar café",
      kind: "task",
      payload: { section: "inbox", note: "Moído", date: "2026-09-09", state: "active" },
    });
    const sourceKey = `${tasks.json.source.id}|${item.json.item.id}|${item.json.item.id}`;
    await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: sourceKey, done: true });

    const response = await h.request(owner.token, "POST", "/api/tasks/sync/pull", {});

    expect(response.status).toBe(200);
    expect(response.json.has_more).toBe(false);
    expect(response.json.after).toBe(response.json.until);
    expect(response.json.accessible_source_ids).toEqual([tasks.json.source.id]);
    expect(response.json.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resource: "source", id: tasks.json.source.id, deleted: false }),
        expect.objectContaining({
          resource: "item",
          id: item.json.item.id,
          deleted: false,
          data: expect.objectContaining({ title: "Comprar café", assignee_id: null }),
        }),
        expect.objectContaining({
          resource: "completion",
          id: sourceKey,
          deleted: false,
          data: expect.objectContaining({ source_key: sourceKey, done: true }),
        }),
      ]),
    );
    expect(response.json.documents.some((doc: { id: string }) => doc.id === list.json.source.id)).toBe(false);
    expect(response.json.documents.every((doc: { version: number }) => doc.version > 0)).toBe(true);
  });

  it("reapplying the same operation uses the receipt and does not duplicate the task", async () => {
    const source = await h.request(owner.token, "POST", "/api/sources", {
      type: "tasks",
      title: `Tarefas ${randomUUID()}`,
      category_ids: [],
    });
    // Tasks is a singleton: the API returns the existing source.
    const operation = {
      type: "item.create",
      operation_id: randomUUID(),
      id: randomUUID(),
      source_id: source.json.source.id,
      base_version: null,
      data: { title: "Uma vez só", kind: "task", payload: { state: "active" }, assignee_id: null },
    };
    const first = await h.request(owner.token, "POST", "/api/tasks/sync/push", operation);
    const replay = await h.request(owner.token, "POST", "/api/tasks/sync/push", operation);

    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ status: "applied", duplicate: false, id: operation.id });
    expect(replay.json).toEqual({ ...first.json, duplicate: true });
    const rows = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_items WHERE id=?1")
      .bind(operation.id)
      .first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });

  it("a member edits and completes the shared task; revocation removes the source from the manifest", async () => {
    const member = await h.createUser("Pessoa convidada");
    const snapshot = await h.request(owner.token, "POST", "/api/tasks/sync/pull", {});
    const source = snapshot.json.documents.find((doc: any) => doc.resource === "source" && !doc.deleted);
    const item = snapshot.json.documents.find((doc: any) => doc.resource === "item" && !doc.deleted);
    await h.db
      .prepare("INSERT INTO source_members(source_id,user_id,role) VALUES(?1,?2,'editor')")
      .bind(source.id, member.id)
      .run();

    const memberPull = await h.request(member.token, "POST", "/api/tasks/sync/pull", {});
    expect(memberPull.json.accessible_source_ids).toContain(source.id);
    expect(memberPull.json.documents.find((doc: any) => doc.id === source.id)?.data.shared_role).toBe("member");
    const memberItem = memberPull.json.documents.find((doc: any) => doc.id === item.id);
    const edited = await h.request(member.token, "POST", "/api/tasks/sync/push", {
      type: "item.update",
      operation_id: randomUUID(),
      id: item.id,
      source_id: source.id,
      base_version: memberItem.version,
      data: { payload: { ...memberItem.data.payload, note: "Feito em conjunto" } },
    });
    expect(edited.json.status).toBe("applied");

    const key = `${source.id}|${item.id}|${item.id}`;
    const currentCompletion = memberPull.json.documents.find((doc: any) => doc.id === key);
    const completed = await h.request(member.token, "POST", "/api/tasks/sync/push", {
      type: "completion.set",
      operation_id: randomUUID(),
      id: key,
      source_id: source.id,
      base_version: currentCompletion?.version ?? null,
      data: { source_key: key, done: true },
    });
    expect(completed.json.status).toBe("applied");
    expect((await h.request(owner.token, "POST", "/api/tasks/sync/pull", {})).json.documents).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: key, deleted: false })]),
    );

    await h.db.prepare("DELETE FROM source_members WHERE source_id=?1 AND user_id=?2").bind(source.id, member.id).run();
    const revoked = await h.request(member.token, "POST", "/api/tasks/sync/pull", {});
    expect(revoked.json.accessible_source_ids).not.toContain(source.id);
    expect(revoked.json.documents.filter((doc: any) => doc.source_id === source.id && !doc.deleted)).toEqual([]);
    const denied = await h.request(member.token, "POST", "/api/tasks/sync/push", {
      type: "item.update",
      operation_id: randomUUID(),
      id: item.id,
      source_id: source.id,
      base_version: edited.json.version,
      data: { title: "Não pode" },
    });
    expect(denied.status).toBe(404);
  });

  it("does not deliver later changes to the former owner after transferring and revoking access", async () => {
    const former = await h.createUser("Antigo dono sintético");
    const current = await h.createUser("Novo dono sintético");
    const created = await h.request(former.token, "POST", "/api/sources", {
      type: "tasks",
      title: "Quadro transferido",
      category_ids: [],
    });
    const sourceId = created.json.source.id;
    const item = await h.request(former.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Tarefa original",
      kind: "task",
      payload: { note: "Nota original" },
    });
    const itemId = item.json.item.id;
    const invite = await h.request(former.token, "POST", `/api/sources/${sourceId}/invite`, {});
    expect((await h.request(current.token, "POST", `/api/invites/${invite.json.token}/accept`, {})).status).toBe(201);
    expect(
      (await h.request(former.token, "POST", `/api/sources/${sourceId}/transfer`, { to_user_id: current.id })).status,
    ).toBe(201);
    expect((await h.request(current.token, "POST", `/api/sources/${sourceId}/transfer/accept`, {})).status).toBe(200);
    expect((await h.request(current.token, "DELETE", `/api/sources/${sourceId}/members/${former.id}`)).status).toBe(
      200,
    );
    expect(
      (
        await h.request(current.token, "PATCH", `/api/sources/${sourceId}/items/${itemId}`, {
          title: "Título privado posterior",
          payload: { note: "Nota privada posterior" },
        })
      ).status,
    ).toBe(200);

    const pulled = await h.request(former.token, "POST", "/api/tasks/sync/pull", { after: 0, limit: 100 });
    expect(pulled.json.accessible_source_ids).not.toContain(sourceId);
    expect(pulled.json.documents.filter((doc: any) => doc.source_id === sourceId && !doc.deleted)).toEqual([]);
  });

  it("the new owner receives the initial state and later changes, including when continuing the snapshot", async () => {
    const former = await h.createUser("Dono anterior do snapshot");
    const current = await h.createUser("Dono atual do snapshot");
    const created = await h.request(former.token, "POST", "/api/sources", {
      type: "tasks",
      title: "Quadro com snapshot",
      category_ids: [],
    });
    const sourceId = created.json.source.id;
    const first = await h.request(former.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Primeiro item",
      kind: "task",
      payload: { note: "Nota inicial" },
    });
    const invite = await h.request(former.token, "POST", `/api/sources/${sourceId}/invite`, {});
    expect((await h.request(current.token, "POST", `/api/invites/${invite.json.token}/accept`, {})).status).toBe(201);
    expect(
      (await h.request(former.token, "POST", `/api/sources/${sourceId}/transfer`, { to_user_id: current.id })).status,
    ).toBe(201);
    expect((await h.request(current.token, "POST", `/api/sources/${sourceId}/transfer/accept`, {})).status).toBe(200);

    const initial = await h.request(current.token, "POST", "/api/tasks/sync/pull", { after: 0, limit: 1 });
    expect(initial.status).toBe(200);
    expect(initial.json.accessible_source_ids).toContain(sourceId);
    const initialDocuments = [...initial.json.documents];
    let cursor = initial.json;
    while (cursor.has_more || cursor.snapshot) {
      const next = await h.request(current.token, "POST", "/api/tasks/sync/pull", {
        after: cursor.after,
        until: cursor.until,
        limit: 1,
        ...(cursor.snapshot ? { snapshot: cursor.snapshot } : {}),
      });
      expect(next.status).toBe(200);
      initialDocuments.push(...next.json.documents);
      cursor = next.json;
    }
    expect(initialDocuments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resource: "source", id: sourceId, deleted: false }),
        expect.objectContaining({
          resource: "item",
          id: first.json.item.id,
          deleted: false,
          data: expect.objectContaining({ title: "Primeiro item", payload: { note: "Nota inicial" } }),
        }),
      ]),
    );

    const edited = await h.request(current.token, "PATCH", `/api/sources/${sourceId}/items/${first.json.item.id}`, {
      title: "Alteração do novo dono",
      payload: { note: "Nota posterior" },
    });
    expect(edited.status).toBe(200);
    const later = await h.request(current.token, "POST", "/api/tasks/sync/pull", { after: cursor.after, limit: 100 });
    expect(later.status).toBe(200);
    expect(later.json.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resource: "item",
          id: first.json.item.id,
          deleted: false,
          data: expect.objectContaining({ title: "Alteração do novo dono", payload: { note: "Nota posterior" } }),
        }),
      ]),
    );
  });

  it("the owner changes sections with version conflict handling and reopens a completion", async () => {
    const initial = await h.request(owner.token, "POST", "/api/tasks/sync/pull", {});
    const source = initial.json.documents.find((doc: any) => doc.resource === "source" && !doc.deleted);
    const changed = await h.request(owner.token, "POST", "/api/tasks/sync/push", {
      type: "source.update",
      operation_id: randomUUID(),
      id: source.id,
      source_id: source.id,
      base_version: source.version,
      data: {
        config: {
          ...source.data.config,
          sections: [...(source.data.config.sections ?? []), { id: "later", label: "Depois" }],
        },
      },
    });
    expect(changed.json.status).toBe("applied");
    const stale = await h.request(owner.token, "POST", "/api/tasks/sync/push", {
      type: "source.update",
      operation_id: randomUUID(),
      id: source.id,
      source_id: source.id,
      base_version: source.version,
      data: { title: "Versão antiga" },
    });
    expect(stale.json).toMatchObject({ status: "conflict", current: { version: changed.json.version } });

    const completion = initial.json.documents.find((doc: any) => doc.resource === "completion" && !doc.deleted);
    const reopened = await h.request(owner.token, "POST", "/api/tasks/sync/push", {
      type: "completion.set",
      operation_id: randomUUID(),
      id: completion.id,
      source_id: completion.source_id,
      base_version: completion.version,
      data: { source_key: completion.id, done: false },
    });
    expect(reopened.json.status).toBe("applied");
    const latest = await h.request(owner.token, "POST", "/api/tasks/sync/pull", {});
    expect(latest.json.documents.find((doc: any) => doc.id === completion.id)).toMatchObject({
      deleted: true,
      version: reopened.json.version,
    });
  });

  it("does not mix replicas when the session switches account during a send", async () => {
    const other = await h.createUser("Outra conta");
    const response = await h.request(other.token, "POST", "/api/tasks/sync/pull", {}, { "X-Tasks-Account": owner.id });
    expect(response.status).toBe(409);
    expect(response.json).toEqual({ error: "account_mismatch" });
  });
});

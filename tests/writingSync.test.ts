import { afterAll, describe, expect, it } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

// Schedule a real competing write immediately before the atomic sync batch.
function beforeBatch(db: D1Database, compete: () => Promise<void>): D1Database {
  return new Proxy(db, {
    get(target, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          await compete();
          return target.batch(statements);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("protocolo offline do Caderno", () => {
  let h: Harness;

  it("preserva árvore, retry e as duas versões no conflito de texto", async () => {
    h = await makeHarness();
    const user = await h.createUser("Caderno sync");
    const headers = { "X-Writing-Account": user.id };
    const initial = await h.request(user.token, "POST", "/api/writing/sync/pull", { after: 0, limit: 100 }, headers);
    expect(initial.status).toBe(200);

    const parentId = randomUUID();
    const create = {
      type: "page.create",
      operation_id: randomUUID(),
      id: parentId,
      base_version: null,
      data: { kind: "page", title: "Ideias", body: "primeira versão", parent_id: null },
    };
    const applied = await h.request(user.token, "POST", "/api/writing/sync/push", create, headers);
    expect(applied.json).toMatchObject({ status: "applied", id: parentId, duplicate: false });
    expect((await h.request(user.token, "POST", "/api/writing/sync/push", create, headers)).json).toMatchObject({
      status: "applied",
      id: parentId,
      duplicate: true,
    });

    const pulled = await h.request(user.token, "POST", "/api/writing/sync/pull", { after: 0, limit: 100 }, headers);
    const page = pulled.json.documents.find((doc: any) => doc.id === parentId);
    expect(page).toMatchObject({ deleted: false, data: { title: "Ideias", body: "primeira versão", parent_id: null } });

    const update = await h.request(
      user.token,
      "POST",
      "/api/writing/sync/push",
      {
        type: "page.update",
        operation_id: randomUUID(),
        id: parentId,
        base_version: page.version,
        data: { body: "versão do servidor" },
      },
      headers,
    );
    expect(update.json).toMatchObject({ status: "applied", id: parentId });

    const stale = await h.request(
      user.token,
      "POST",
      "/api/writing/sync/push",
      {
        type: "page.update",
        operation_id: randomUUID(),
        id: parentId,
        base_version: page.version,
        data: { body: "versão local preservada" },
      },
      headers,
    );
    expect(stale.json).toMatchObject({
      status: "conflict",
      current: { id: parentId, data: { body: "versão do servidor" } },
    });
    expect(stale.json.proposed).toMatchObject({ data: { body: "versão local preservada" } });
  }, 30_000);

  afterAll(async () => {
    await h?.dispose();
  });
  it.each([false, true])(
    "hides private conflicts and tombstones, including encrypted content (server=%s)",
    async (server) => {
      const isolated = await makeHarness(server ? { CONTENT_KEK: randomBytes(32).toString("base64") } : {});
      try {
        const owner = await isolated.createUser(),
          stranger = await isolated.createUser(),
          member = await isolated.createUser();
        const root = randomUUID(),
          id = randomUUID();
        const push = (user: typeof owner, operation: unknown) =>
          isolated.request(user.token, "POST", "/api/writing/sync/push", operation, { "X-Writing-Account": user.id });
        await push(owner, {
          type: "page.create",
          operation_id: randomUUID(),
          id: root,
          base_version: null,
          data: { kind: "folder", title: "Synthetic shared root" },
        });
        const created = await push(owner, {
          type: "page.create",
          operation_id: randomUUID(),
          id,
          base_version: null,
          data: { kind: "page", parent_id: root, title: "Synthetic private title", body: "Synthetic private body" },
        });
        expect(created.json.status).toBe("applied");
        if (!server)
          await isolated.db
            .prepare("UPDATE note_pages SET title='',body='',title_enc=?1,body_enc=?2,enc=1,enc_mode='e2e' WHERE id=?3")
            .bind("synthetic-e2e-title", "synthetic-e2e-body", id)
            .run();
        await isolated.db
          .prepare("INSERT INTO note_page_members(note_page_id,user_id) VALUES(?1,?2)")
          .bind(root, member.id)
          .run();
        const operations = [
          {
            type: "page.update",
            operation_id: randomUUID(),
            id,
            base_version: 0,
            data: { body: "Proposed synthetic body" },
          },
          { type: "page.delete", operation_id: randomUUID(), id, base_version: 0 },
          {
            type: "page.create",
            operation_id: randomUUID(),
            id,
            base_version: null,
            data: { kind: "page", title: "Proposed synthetic title" },
          },
        ];
        for (const operation of operations) {
          const denied = await push(stranger, operation);
          expect(denied.status).toBe(200);
          expect(denied.json).toEqual({
            status: "conflict",
            operation_id: operation.operation_id,
            current: null,
            proposed: operation,
          });
          for (const user of [owner, member]) {
            const allowed = await push(user, operation);
            expect(allowed.json).toMatchObject({
              status: "conflict",
              current: {
                id,
                deleted: false,
                data: server
                  ? { title: "Synthetic private title", body: "Synthetic private body", enc: false }
                  : {
                      title: "",
                      body: "",
                      title_enc: "synthetic-e2e-title",
                      body_enc: "synthetic-e2e-body",
                      enc: true,
                    },
              },
            });
            if (user === member)
              expect(allowed.json.current.data).toMatchObject({
                shared_role: "member",
                category_id: null,
                source_id: null,
              });
          }
        }
        const sharedRoot = await push(member, { ...operations[0], id: root });
        expect(sharedRoot.json.current.data.shared_root).toBe(true);
        await isolated.db
          .prepare("DELETE FROM note_page_members WHERE note_page_id=?1 AND user_id=?2")
          .bind(root, member.id)
          .run();
        for (const operation of operations) expect((await push(member, operation)).json.current).toBeNull();
        expect((await isolated.request(stranger.token, "PATCH", `/api/writing/${id}`, { body: "Denied" })).status).toBe(
          404,
        );
        expect(
          (
            await isolated.request(stranger.token, "POST", "/api/writing/sync/push", operations[0], {
              "X-Writing-Account": owner.id,
            })
          ).status,
        ).toBe(422);
        const version = await isolated.db
          .prepare("SELECT version FROM writing_sync_versions WHERE id=?1")
          .bind(id)
          .first<{ version: number }>();
        expect(
          (await push(owner, { ...operations[1], operation_id: randomUUID(), base_version: version!.version })).json
            .status,
        ).toBe("applied");
        expect((await push(owner, operations[0])).json.current).toMatchObject({ id, deleted: true, data: null });
        for (const user of [member, stranger]) expect((await push(user, operations[0])).json.current).toBeNull();
        expect(
          (await isolated.request(stranger.token, "POST", "/api/writing/sync/pull", { after: 0 })).json.documents,
        ).toEqual([]);
      } finally {
        await isolated.dispose();
      }
    },
  );

  it.each([false, true])("rechecks access after a real version race (revoked=%s)", async (revoked) => {
    const isolated = await makeHarness();
    try {
      const owner = await isolated.createUser(),
        member = await isolated.createUser();
      const id = randomUUID();
      const created = await isolated.request(owner.token, "POST", "/api/writing/sync/push", {
        type: "page.create",
        operation_id: randomUUID(),
        id,
        base_version: null,
        data: { kind: "page", title: "Race title", body: "Before race" },
      });
      await isolated.db
        .prepare("INSERT INTO note_page_members(note_page_id,user_id) VALUES(?1,?2)")
        .bind(id, member.id)
        .run();
      const operation = {
        type: "page.update",
        operation_id: randomUUID(),
        id,
        base_version: created.json.version,
        data: { body: "Local proposal" },
      };
      const racingDb = beforeBatch(isolated.db, async () => {
        await isolated.db.prepare("UPDATE note_pages SET body='Competing version' WHERE id=?1").bind(id).run();
        if (revoked)
          await isolated.db
            .prepare("DELETE FROM note_page_members WHERE note_page_id=?1 AND user_id=?2")
            .bind(id, member.id)
            .run();
      });
      const result = await isolated.requestWithEnv(
        { DB: racingDb },
        member.token,
        "POST",
        "/api/writing/sync/push",
        operation,
      );
      expect(result.status).toBe(200);
      expect(result.json.status).toBe("conflict");
      expect(result.json.proposed).toEqual(operation);
      if (revoked) expect(result.json.current).toBeNull();
      else
        expect(result.json.current).toMatchObject({
          id,
          data: { body: "Competing version", shared_role: "member", shared_root: true },
        });
      expect(
        await isolated.db
          .prepare("SELECT 1 FROM writing_sync_receipts WHERE operation_id=?1")
          .bind(operation.operation_id)
          .first(),
      ).toBeNull();
      expect(await isolated.db.prepare("SELECT body FROM note_pages WHERE id=?1").bind(id).first()).toEqual({
        body: "Competing version",
      });
    } finally {
      await isolated.dispose();
    }
  });

  it.each([false, true])(
    "scopes a create collision caught after the version check (same owner=%s)",
    async (sameOwner) => {
      const isolated = await makeHarness();
      try {
        const user = await isolated.createUser(),
          competitor = sameOwner ? user : await isolated.createUser();
        const id = randomUUID();
        const operation = {
          type: "page.create",
          operation_id: randomUUID(),
          id,
          base_version: null,
          data: { kind: "page", title: "Local creation" },
        };
        const racingDb = beforeBatch(isolated.db, async () => {
          const competing = await isolated.request(competitor.token, "POST", "/api/writing/sync/push", {
            ...operation,
            operation_id: randomUUID(),
            data: { kind: "page", title: "Competing private title", body: "Competing private body" },
          });
          expect(competing.json.status).toBe("applied");
        });
        const result = await isolated.requestWithEnv(
          { DB: racingDb },
          user.token,
          "POST",
          "/api/writing/sync/push",
          operation,
        );
        expect(result.status).toBe(200);
        expect(result.json.status).toBe("conflict");
        if (sameOwner)
          expect(result.json.current).toMatchObject({
            id,
            data: { title: "Competing private title", body: "Competing private body" },
          });
        else
          expect(result.json).toEqual({
            status: "conflict",
            operation_id: operation.operation_id,
            current: null,
            proposed: operation,
          });
        expect(
          await isolated.db
            .prepare("SELECT 1 FROM writing_sync_receipts WHERE operation_id=?1")
            .bind(operation.operation_id)
            .first(),
        ).toBeNull();
      } finally {
        await isolated.dispose();
      }
    },
  );

  it("keeps mutation restrictions, member-created children and deletion conflicts", async () => {
    const isolated = await makeHarness();
    try {
      const owner = await isolated.createUser(),
        member = await isolated.createUser();
      const root = randomUUID(),
        child = randomUUID();
      const push = (user: typeof owner, operation: unknown, env?: Record<string, unknown>) =>
        isolated.requestWithEnv(env ?? {}, user.token, "POST", "/api/writing/sync/push", operation);
      const created = await push(owner, {
        type: "page.create",
        operation_id: randomUUID(),
        id: root,
        base_version: null,
        data: { kind: "folder", title: "Shared" },
      });
      await isolated.db
        .prepare("INSERT INTO note_page_members(note_page_id,user_id) VALUES(?1,?2)")
        .bind(root, member.id)
        .run();
      const update = {
        type: "page.update",
        operation_id: randomUUID(),
        id: root,
        base_version: created.json.version,
        data: { position: 9 },
      };
      expect((await push(member, update)).status).toBe(403);
      const deletion = {
        type: "page.delete",
        operation_id: randomUUID(),
        id: root,
        base_version: created.json.version,
      };
      expect((await push(member, deletion)).status).toBe(403);
      const childCreated = await push(member, {
        type: "page.create",
        operation_id: randomUUID(),
        id: child,
        base_version: null,
        data: { kind: "page", parent_id: root, title: "Member child" },
      });
      expect(childCreated.json.status).toBe("applied");
      const edit = {
        type: "page.update",
        operation_id: randomUUID(),
        id: child,
        base_version: childCreated.json.version,
        data: { body: "Member edit" },
      };
      const edited = await push(member, edit);
      expect(edited.json.status).toBe("applied");
      expect((await push(member, edit)).json).toMatchObject({
        status: "applied",
        duplicate: true,
        version: edited.json.version,
      });
      const conflict = await push(member, { ...edit, operation_id: randomUUID() });
      expect(conflict.json.current.data).toMatchObject({
        body: "Member edit",
        shared_role: "member",
        shared_mine: true,
      });
      expect(
        (
          await push(member, {
            type: "page.delete",
            operation_id: randomUUID(),
            id: child,
            base_version: edited.json.version,
          })
        ).json.status,
      ).toBe("applied");
      const racingDb = beforeBatch(isolated.db, async () => {
        await isolated.db.prepare("DELETE FROM note_pages WHERE id=?1").bind(root).run();
      });
      const raced = await push(owner, deletion, { DB: racingDb });
      expect(raced.json.current).toMatchObject({ id: root, deleted: true, data: null });
      expect((await push(member, deletion)).json.current).toBeNull();
    } finally {
      await isolated.dispose();
    }
  });
  it("preserves the encrypted body when only the title changes", async () => {
    const encrypted = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
    try {
      const user = await encrypted.createUser();
      const id = randomUUID();
      const created = await encrypted.request(user.token, "POST", "/api/writing/sync/push", {
        type: "page.create",
        operation_id: randomUUID(),
        id,
        base_version: null,
        data: { kind: "page", title: "Synthetic title", body: "Synthetic private body" },
      });
      expect(created.json.status).toBe("applied");
      const updated = await encrypted.request(user.token, "POST", "/api/writing/sync/push", {
        type: "page.update",
        operation_id: randomUUID(),
        id,
        base_version: created.json.version,
        data: { title: "Changed" },
      });
      expect(updated.json.status).toBe("applied");
      const read = await encrypted.request(user.token, "POST", "/api/writing/sync/pull", { after: 0, limit: 100 });
      expect(read.json.documents.find((x: { id: string }) => x.id === id).data).toMatchObject({
        title: "Changed",
        body: "Synthetic private body",
      });
    } finally {
      await encrypted.dispose();
    }
  });
});

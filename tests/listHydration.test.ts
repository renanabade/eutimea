import "fake-indexeddb/auto";
import { Dexie } from "dexie";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { openListLocal } from "../src/features/list/local/store";
import { listLocalNamespace, openListVault } from "../src/features/list/local/vault";
import { ListLocalError, type ListSyncTransport } from "../src/features/list/local/transport";
import type { ListSyncPage, ListSyncPull } from "../shared/list/sync";

Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

describe("authorized hydration without resetting the replica", () => {
  let h: Harness, owner: TestUser, member: TestUser, stranger: TestUser;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: Buffer.alloc(32, 19).toString("base64") });
    owner = await h.createUser("Dona sintética");
    member = await h.createUser("Participante sintética");
    stranger = await h.createUser("Outra conta sintética");
  });
  afterAll(async () => {
    await h?.dispose();
  });
  async function request(user: TestUser, path: string, body?: unknown, method = "POST") {
    const result = await h.request(user.token, method, `/api${path}`, body, { "X-List-Account": user.id });
    expect(result.status).toBeLessThan(300);
    return result.json;
  }
  async function fixture() {
    const source = (await request(owner, "/sources", { type: "list", title: "Lista sintética", category_ids: [] }))
      .source;
    const items = [];
    for (let n = 0; n < 5; n++)
      items.push(
        (
          await request(owner, `/sources/${source.id}/items`, {
            title: `Item sintético ${n}`,
            kind: "task",
            payload: n === 0 ? { note: "Texto sintético cifrado" } : {},
          })
        ).item,
      );
    const key = `${source.id}|2026-10-01|${items[0].id}`;
    await request(owner, "/completion/toggle", { source_key: key, done: true });
    return { source, items, key };
  }
  async function grant(sourceId: string) {
    const invite = await request(owner, `/sources/${sourceId}/invite`, {});
    await request(member, `/invites/${invite.token}/accept`, {});
  }
  const revoke = (id: string) => request(owner, `/sources/${id}/members/${member.id}`, undefined, "DELETE");
  function transport(user: TestUser, limit = 1) {
    const calls: ListSyncPull[] = [];
    const value: ListSyncTransport = {
      authenticate: async () => user.id,
      pull: async (query) => {
        calls.push(query);
        return request(user, "/list/sync/pull", { ...query, limit });
      },
      push: (operation) => request(user, "/list/sync/push", operation),
    };
    return { value, calls };
  }
  async function legacy(deviceId: string, page: ListSyncPage) {
    const namespace = await listLocalNamespace(member.id, deviceId),
      vault = await openListVault(namespace);
    const db = new Dexie(namespace);
    db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
    await db.open();
    for (const doc of page.documents) {
      const key = JSON.stringify([doc.resource, doc.id]);
      await db.table("docs").put({ key, value: await vault.encrypt(doc, "docs", key) });
    }
    await db.table("meta").put({
      id: "checkpoint",
      value: await vault.encrypt(
        { after: page.after, ready: true, accessible: page.accessible_source_ids },
        "meta",
        "checkpoint",
      ),
    });
    db.close();
  }
  it("a cursor older than the invitation receives old items and completions across several pages; reload neither duplicates nor repeats hydration", async () => {
    const { source, items, key } = await fixture(),
      deviceId = randomUUID(),
      t = transport(member);
    let store = await openListLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    const before = await h.db
      .prepare("SELECT * FROM source_items WHERE source_id=?1 ORDER BY id")
      .bind(source.id)
      .all();
    expect(before.results.every((row) => row.enc === 1 && typeof row.title_enc === "string")).toBe(true);
    expect(before.results.some((row) => typeof row.payload_enc === "string")).toBe(true);
    expect(before.results.every((row) => row.title === "")).toBe(true);
    const versions = await h.db
      .prepare("SELECT * FROM list_sync_versions WHERE source_id=?1 AND resource!='source' ORDER BY id")
      .bind(source.id)
      .all();
    const completion = await h.db.prepare("SELECT * FROM completion_log WHERE source_key=?1").bind(key).first();
    await grant(source.id);
    await store.sync();
    expect(
      (await store.sources())
        .find((s) => s.id === source.id)
        ?.items.map((i) => i.id)
        .sort(),
    ).toEqual(items.map((i) => i.id).sort());
    expect(await store.doneKeys()).toContain(key);
    expect(
      (await h.db.prepare("SELECT * FROM source_items WHERE source_id=?1 ORDER BY id").bind(source.id).all()).results,
    ).toEqual(before.results);
    expect(
      (
        await h.db
          .prepare("SELECT * FROM list_sync_versions WHERE source_id=?1 AND resource!='source' ORDER BY id")
          .bind(source.id)
          .all()
      ).results,
    ).toEqual(versions.results);
    expect(await h.db.prepare("SELECT * FROM completion_log WHERE source_key=?1").bind(key).first()).toEqual(
      completion,
    );
    expect(t.calls.filter((q) => q.after === 0).length).toBeGreaterThan(1);
    await store.close();
    t.calls.length = 0;
    store = await openListLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    expect((await store.sources()).find((s) => s.id === source.id)?.items).toHaveLength(5);
    expect(await store.doneKeys()).toContain(key);
    expect(t.calls.some((q) => q.after === 0)).toBe(false);
    await store.close();
    const ownStore = await openListLocal({
      userId: owner.id,
      deviceId: randomUUID(),
      transport: transport(owner, 2).value,
    });
    await ownStore.sync();
    expect((await ownStore.sources()).find((s) => s.id === source.id)?.items).toHaveLength(5);
    expect(await ownStore.doneKeys()).toContain(key);
    await ownStore.close();
  }, 60_000);
  it("recovers an old checkpoint already affected; send failure and lost response preserve queue, receipt and IDs", async () => {
    const { source, items, key } = await fixture(),
      deviceId = randomUUID();
    const prior = await request(member, "/list/sync/pull", { after: 0, limit: 100 });
    await grant(source.id);
    const delta = await request(member, "/list/sync/pull", { after: prior.after, limit: 100 });
    expect(delta.documents.filter((d: any) => d.source_id === source.id).map((d: any) => d.resource)).toEqual([
      "source",
    ]);
    await legacy(deviceId, delta);
    const t = transport(member, 2),
      push = t.value.push;
    t.value.push = async () => {
      throw new ListLocalError("offline");
    };
    let store = await openListLocal({ userId: member.id, deviceId, transport: t.value });
    const id = randomUUID(),
      queued = await store.write({
        type: "item.create",
        id,
        source_id: source.id,
        data: { title: "Rascunho sintético", kind: "task", payload: {} },
      });
    await expect(store.sync()).rejects.toThrow("offline");
    expect(
      (await store.sources())
        .find((s) => s.id === source.id)
        ?.items.map((i) => i.id)
        .sort(),
    ).toEqual([...items.map((i) => i.id), id].sort());
    expect(await store.doneKeys()).toContain(key);
    expect((await store.pending())[0].operationId).toBe(queued.operation_id);
    await store.close();
    let lost = true;
    t.value.push = async (operation) => {
      const result = await push(operation);
      if (lost) {
        lost = false;
        throw new ListLocalError("lost_response");
      }
      return result;
    };
    store = await openListLocal({ userId: member.id, deviceId, transport: t.value });
    await expect(store.sync()).rejects.toThrow("lost_response");
    await store.sync();
    expect(await store.pending()).toEqual([]);
    expect((await store.sources()).find((s) => s.id === source.id)?.items).toHaveLength(6);
    expect(
      await h.db
        .prepare("SELECT COUNT(*) n FROM list_sync_receipts WHERE operation_id=?1")
        .bind(queued.operation_id)
        .first(),
    ).toEqual({ n: 1 });
    await store.close();
  }, 60_000);
  it("revocation between pages does not deliver later content; rejoining hydrates again; strangers and non-lists stay out", async () => {
    const { source, items } = await fixture(),
      t = transport(member),
      deviceId = randomUUID();
    const store = await openListLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    await grant(source.id);
    const pull = t.value.pull;
    let revoked = false;
    t.value.pull = async (query) => {
      const page = await pull(query);
      if (query.after === 0 && !revoked) {
        revoked = true;
        await revoke(source.id);
      } else if (revoked) expect(page.documents.filter((d) => d.source_id === source.id && !d.deleted)).toEqual([]);
      return page;
    };
    await store.sync();
    expect((await store.sources()).some((s) => s.id === source.id)).toBe(false);
    expect(
      (await request(stranger, "/list/sync/pull", { after: 0, limit: 100 })).documents.filter(
        (d: any) => d.source_id === source.id && !d.deleted,
      ),
    ).toEqual([]);
    const denied = await h.request(member.token, "POST", "/api/list/sync/push", {
      type: "item.update",
      operation_id: randomUUID(),
      id: items[0].id,
      source_id: source.id,
      base_version: 1,
      data: { title: "Negado" },
    });
    expect(denied.status).toBe(404);
    t.value.pull = pull;
    await grant(source.id);
    await store.sync();
    expect((await store.sources()).find((s) => s.id === source.id)?.items).toHaveLength(5);
    const nonList = (await request(owner, "/sources", { type: "note", title: "Nota fora do escopo", category_ids: [] }))
      .source;
    await grant(nonList.id);
    await store.sync();
    expect((await store.sources()).some((s) => s.id === nonList.id)).toBe(false);
    await store.close();
  }, 60_000);
  it("resumes interrupted hydration without advancing the reread cursor; a change and a deletion beyond until arrive in the next delta", async () => {
    const { source, items, key } = await fixture(),
      t = transport(member),
      deviceId = randomUUID();
    let store = await openListLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    await grant(source.id);
    const pull = t.value.pull;
    let scanning = false,
      failed = false;
    t.value.pull = async (query) => {
      if (query.after === 0) scanning = true;
      else if (scanning && !failed) {
        failed = true;
        throw new ListLocalError("interrupted");
      }
      return pull(query);
    };
    await expect(store.sync()).rejects.toThrow("interrupted");
    await store.close();
    t.value.pull = pull;
    store = await openListLocal({ userId: member.id, deviceId, transport: t.value });
    let changed = false;
    t.value.pull = async (query) => {
      const page = await pull(query);
      if (query.after === 0 && !changed) {
        changed = true;
        await request(
          owner,
          `/sources/${source.id}/items/${items[1].id}`,
          { title: "Edição durante páginas" },
          "PATCH",
        );
        await request(owner, `/sources/${source.id}/items/${items[2].id}`, undefined, "DELETE");
        await request(owner, "/completion/toggle", { source_key: key, done: false });
      }
      return page;
    };
    await store.sync();
    const result = (await store.sources()).find((s) => s.id === source.id)!;
    expect(result.items).toHaveLength(4);
    expect(result.items.find((i) => i.id === items[1].id)?.title).toBe("Edição durante páginas");
    expect(result.items.some((i) => i.id === items[2].id)).toBe(false);
    expect(await store.doneKeys()).not.toContain(key);
    await store.close();
  }, 60_000);
});

import "fake-indexeddb/auto";
import { Dexie } from "dexie";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { openCycleLocal } from "../src/features/cycle/local/store";
import { cycleLocalNamespace, openCycleVault } from "../src/features/cycle/local/vault";
import { CycleLocalError, type CycleSyncTransport } from "../src/features/cycle/local/transport";
import type { CycleSyncDocument, CycleSyncPage, CycleSyncPull, CycleSyncOperation } from "../shared/cycle/sync";

Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

describe("ROTINA-001: authorized hydration of activities and occurrences", () => {
  let h: Harness, owner: TestUser, member: TestUser, stranger: TestUser;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: Buffer.alloc(32, 27).toString("base64") });
    owner = await h.createUser("Dona sintética");
    member = await h.createUser("Participante sintética");
    stranger = await h.createUser("Terceira sintética");
  });
  afterAll(async () => {
    await h?.dispose();
  });
  async function request(user: TestUser, path: string, body?: unknown, method = "POST") {
    const result = await h.request(user.token, method, `/api${path}`, body, { "X-Cycle-Account": user.id });
    expect(result.status).toBeLessThan(300);
    return result.json;
  }
  async function fixture() {
    const source = (
      await request(owner, "/sources", {
        type: "cycle",
        title: "Rotina sintética",
        config: { cycle_weeks: 4 },
        category_ids: [],
      })
    ).source;
    const items = [];
    for (let n = 0; n < 5; n++)
      items.push(
        (
          await request(owner, `/sources/${source.id}/items`, {
            title: `Atividade sintética ${n}`,
            kind: "item",
            payload: { freq: "semanal", dow: [4], cycle: [1, 3], note: "Texto sintético cifrado" },
          })
        ).item,
      );
    const keys = items.slice(0, 4).map((item) => `${source.id}|2026-10-01|${item.id}`);
    for (const key of keys) await request(owner, "/completion/toggle", { source_key: key, done: true });
    await request(owner, "/completion/toggle", { source_key: keys[3], done: false });
    await request(owner, `/sources/${source.id}/items/${items[4].id}`, undefined, "DELETE");
    return { source, items, keys };
  }
  async function grant(id: string) {
    const invite = await request(owner, `/sources/${id}/invite`, {});
    await request(member, `/invites/${invite.token}/accept`, {});
  }
  const revoke = (id: string) => request(owner, `/sources/${id}/members/${member.id}`, undefined, "DELETE");
  function transport(user: TestUser, limit = 2) {
    const calls: CycleSyncPull[] = [],
      sent: CycleSyncOperation[] = [];
    const value: CycleSyncTransport = {
      authenticate: async () => user.id,
      pull: async (query) => {
        calls.push(query);
        return request(user, "/cycle/sync/pull", { ...query, limit });
      },
      push: async (operation) => {
        sent.push(structuredClone(operation));
        return request(user, "/cycle/sync/push", operation);
      },
    };
    return { value, calls, sent };
  }
  async function replica(deviceId: string) {
    const namespace = await cycleLocalNamespace(member.id, deviceId),
      vault = await openCycleVault(namespace);
    const db = new Dexie(namespace);
    db.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
    await db.open();
    return { db, vault };
  }
  async function checkpoint(deviceId: string) {
    const { db, vault } = await replica(deviceId);
    const value = await vault.decrypt<{ after: number; hydrated?: string[]; ready: boolean }>(
      (await db.table("meta").get("checkpoint")).value,
      "meta",
      "checkpoint",
    );
    db.close();
    return value;
  }
  async function legacy(deviceId: string, page: CycleSyncPage) {
    const { db, vault } = await replica(deviceId);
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
  async function doneFor(store: Awaited<ReturnType<typeof openCycleLocal>>, id: string) {
    return new Set([...(await store.doneKeys("2026-10-01"))].filter((key) => key.startsWith(`${id}|`)));
  }
  async function serverRows(sourceId: string) {
    return {
      items: (await h.db.prepare("SELECT * FROM source_items WHERE source_id=?1 ORDER BY id").bind(sourceId).all())
        .results,
      versions: (
        await h.db
          .prepare("SELECT * FROM cycle_sync_versions WHERE source_id=?1 ORDER BY resource,id")
          .bind(sourceId)
          .all()
      ).results,
      completions: (
        await h.db.prepare("SELECT * FROM completion_log WHERE source_id=?1 ORDER BY source_key").bind(sourceId).all()
      ).results,
    };
  }
  it("a cursor older than the invite receives items, three checks and tombstones; undo/redo uses the received version and the same key", async () => {
    const { source, items, keys } = await fixture(),
      deviceId = randomUUID(),
      t = transport(member, 1);
    let store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    await grant(source.id);
    const before = await serverRows(source.id);
    expect(
      before.items.every(
        (row) =>
          row.enc === 1 && row.title === "" && typeof row.title_enc === "string" && typeof row.payload_enc === "string",
      ),
    ).toBe(true);
    await store.sync();
    expect(
      (await store.sources())
        .find((s) => s.id === source.id)
        ?.items.map((i) => i.id)
        .sort(),
    ).toEqual(
      items
        .slice(0, 4)
        .map((i) => i.id)
        .sort(),
    );
    expect([...(await doneFor(store, source.id))].sort()).toEqual(keys.slice(0, 3).sort());
    expect(
      Object.fromEntries(
        Object.entries(await store.authors("2026-10-01")).filter(([key]) => key.startsWith(`${source.id}|`)),
      ),
    ).toEqual(Object.fromEntries(keys.slice(0, 3).map((key) => [key, owner.id])));
    expect((await store.documents()).find((d) => d.id === keys[3])).toMatchObject({ deleted: true });
    expect((await store.documents()).find((d) => d.id === items[4].id)).toMatchObject({ deleted: true });
    expect(await serverRows(source.id)).toEqual(before);
    const { db, vault } = await replica(deviceId),
      key = JSON.stringify(["item", items[0].id]),
      row = await db.table("docs").get(key);
    expect(row.value.body).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(row.value.body)).not.toContain("Atividade sintética");
    await expect(vault.decrypt(row.value, "docs", JSON.stringify(["item", items[1].id]))).rejects.toThrow(
      "unreadable_local_data",
    );
    await expect(vault.decrypt(row.value, "outbox", key)).rejects.toThrow("unreadable_local_data");
    db.close();
    const cp = await checkpoint(deviceId);
    expect(cp.hydrated).toContain(source.id);
    await store.close();
    t.calls.length = 0;
    store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    expect((await store.sources()).find((s) => s.id === source.id)?.items).toHaveLength(4);
    expect(t.calls.some((q) => q.after === 0)).toBe(false);
    const version = (await store.documents()).find((d) => d.id === keys[0])!.version;
    await store.write({
      type: "completion.set",
      id: keys[0],
      source_id: source.id,
      data: { source_key: keys[0], done: false },
    });
    await store.sync();
    expect(t.sent.at(-1)).toMatchObject({ id: keys[0], base_version: version });
    expect(await store.pending()).toEqual([]);
    expect(await doneFor(store, source.id)).not.toContain(keys[0]);
    const tombstoneVersion = (await store.documents()).find((d) => d.id === keys[3])!.version;
    await store.write({
      type: "completion.set",
      id: keys[3],
      source_id: source.id,
      data: { source_key: keys[3], done: true },
    });
    await store.sync();
    expect(t.sent.at(-1)).toMatchObject({ id: keys[3], base_version: tombstoneVersion });
    expect(await store.pending()).toEqual([]);
    expect(
      await h.db.prepare("SELECT COUNT(*) n FROM completion_log WHERE source_key=?1").bind(keys[3]).first(),
    ).toEqual({ n: 1 });
    await store.close();
  }, 60_000);
  it("a legacy without a marker keeps drafts, 503 queue, dependencies and frozen send after a lost receipt; retry has one receipt", async () => {
    const { source, items } = await fixture(),
      deviceId = randomUUID();
    const prior = await request(member, "/cycle/sync/pull", { after: 0, limit: 100 });
    await grant(source.id);
    const delta = await request(member, "/cycle/sync/pull", { after: prior.after, limit: 100 });
    expect(
      delta.documents
        .filter((d: CycleSyncDocument) => d.source_id === source.id)
        .map((d: CycleSyncDocument) => d.resource),
    ).toEqual(["source"]);
    await legacy(deviceId, delta);
    const { db, vault } = await replica(deviceId),
      draft = await vault.encrypt({ text: "Rascunho sintético" }, "meta", "draft");
    await db.table("meta").put({ id: "draft", value: draft });
    db.close();
    const t = transport(member),
      push = t.value.push;
    t.value.push = async () => {
      throw new CycleLocalError("synthetic_unavailable", 503);
    };
    let store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    const id = randomUUID(),
      first = await store.write({
        type: "item.create",
        id,
        source_id: source.id,
        data: { title: "Rascunho sintético", kind: "item", payload: { dow: [4] } },
      });
    await store.write({ type: "item.update", id, source_id: source.id, data: { title: "Rascunho final" } });
    await expect(store.sync()).rejects.toThrow("synthetic_unavailable");
    expect(
      (await store.sources())
        .find((s) => s.id === source.id)
        ?.items.map((i) => i.id)
        .sort(),
    ).toEqual([...items.slice(0, 4).map((i) => i.id), id].sort());
    const pending = await store.pending();
    expect(pending[0].operationId).toBe(first.operation_id);
    expect(pending[1].dependsOn).toBe(first.operation_id);
    await store.close();
    let lost = true;
    t.value.push = async (operation) => {
      const result = await push(operation);
      if (lost) {
        lost = false;
        throw new CycleLocalError("lost_response");
      }
      return result;
    };
    store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    await expect(store.sync()).rejects.toThrow("lost_response");
    await store.sync();
    expect(await store.pending()).toEqual([]);
    expect(t.sent[0]).toEqual(t.sent[1]);
    expect((await store.sources()).find((s) => s.id === source.id)?.items.find((i) => i.id === id)?.title).toBe(
      "Rascunho final",
    );
    expect(
      await h.db
        .prepare("SELECT COUNT(*) n FROM cycle_sync_receipts WHERE operation_id=?1")
        .bind(first.operation_id)
        .first(),
    ).toEqual({ n: 1 });
    const again = await replica(deviceId);
    expect((await again.db.table("meta").get("draft")).value).toEqual(draft);
    again.db.close();
    await store.close();
  }, 60_000);
  it("revocation during pages and after hydration removes access and marker; rejoining recovers items and checks", async () => {
    const { source, items, keys } = await fixture(),
      t = transport(member, 1),
      deviceId = randomUUID();
    const store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    await grant(source.id);
    const pull = t.value.pull;
    let revoked = false;
    t.value.pull = async (query) => {
      const page = await pull(query);
      if (query.after === 0 && query.until !== undefined && !revoked) {
        revoked = true;
        await revoke(source.id);
      } else if (revoked) expect(page.documents.filter((d) => d.source_id === source.id && !d.deleted)).toEqual([]);
      return page;
    };
    await store.sync();
    expect(revoked).toBe(true);
    expect((await store.documents()).some((d) => d.source_id === source.id)).toBe(false);
    expect((await checkpoint(deviceId)).hydrated).not.toContain(source.id);
    const denied = await h.request(member.token, "POST", "/api/cycle/sync/push", {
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
    expect((await store.sources()).find((s) => s.id === source.id)?.items).toHaveLength(4);
    expect([...(await doneFor(store, source.id))].sort()).toEqual(keys.slice(0, 3).sort());
    await revoke(source.id);
    await store.sync();
    expect((await store.sources()).some((s) => s.id === source.id)).toBe(false);
    expect((await checkpoint(deviceId)).hydrated).not.toContain(source.id);
    await grant(source.id);
    await store.sync();
    expect((await store.sources()).find((s) => s.id === source.id)?.items).toHaveLength(4);
    await store.close();
  }, 60_000);
  it("interruption and reopening repeat the read without resetting the cursor; revisions beyond the limit arrive in the next delta", async () => {
    const { source, items, keys } = await fixture(),
      t = transport(member, 1),
      deviceId = randomUUID();
    let store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    await grant(source.id);
    const pull = t.value.pull;
    let scanning = false,
      failed = false,
      bound = 0;
    t.value.pull = async (query) => {
      if (query.after === 0 && query.until !== undefined) {
        scanning = true;
        bound = query.until;
      } else if (scanning && !failed) {
        failed = true;
        throw new CycleLocalError("interrupted");
      }
      return pull(query);
    };
    await expect(store.sync()).rejects.toThrow("interrupted");
    await store.close();
    const cp = await checkpoint(deviceId);
    expect(cp.after).toBe(bound);
    expect(cp.hydrated).not.toContain(source.id);
    t.value.pull = pull;
    store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    let changed = false,
      changedVersion = 0;
    t.value.pull = async (query) => {
      const page = await pull(query);
      if (query.after === 0 && query.until !== undefined && !changed) {
        changed = true;
        await request(
          owner,
          `/sources/${source.id}/items/${items[1].id}`,
          { title: "Revisão durante leitura" },
          "PATCH",
        );
        await request(owner, `/sources/${source.id}/items/${items[2].id}`, undefined, "DELETE");
        await request(owner, "/completion/toggle", { source_key: keys[0], done: false });
        changedVersion = (await h.db
          .prepare("SELECT version FROM cycle_sync_clock WHERE singleton=1")
          .first<{ version: number }>())!.version;
        expect(changedVersion).toBeGreaterThan(query.until);
      }
      return page;
    };
    await store.sync();
    expect((await store.sources()).find((s) => s.id === source.id)?.items).toHaveLength(3);
    expect(
      (await store.sources()).find((s) => s.id === source.id)?.items.find((i) => i.id === items[1].id)?.title,
    ).toBe("Revisão durante leitura");
    expect(await doneFor(store, source.id)).not.toContain(keys[0]);
    expect((await checkpoint(deviceId)).after).toBeGreaterThanOrEqual(changedVersion);
    expect(t.calls.some((q) => q.after >= bound && q.until === undefined)).toBe(true);
    await store.close();
  }, 60_000);
  it("the owner keeps data; a third party receives no content and writes nothing; a non-cycle source stays out", async () => {
    const { source, items } = await fixture(),
      own = await openCycleLocal({ userId: owner.id, deviceId: randomUUID(), transport: transport(owner).value });
    await own.sync();
    expect((await own.sources()).find((s) => s.id === source.id)?.items).toHaveLength(4);
    await own.close();
    const other = await openCycleLocal({
      userId: stranger.id,
      deviceId: randomUUID(),
      transport: transport(stranger).value,
    });
    await other.sync();
    expect(await other.sources()).toEqual([]);
    expect(await other.documents()).toEqual([]);
    await expect(
      other.write({ type: "item.update", id: items[0].id, source_id: source.id, data: { title: "Negado" } }),
    ).rejects.toThrow("not_found");
    await other.close();
    const denied = await h.request(stranger.token, "POST", "/api/cycle/sync/push", {
      type: "completion.set",
      operation_id: randomUUID(),
      id: `${source.id}|2026-10-01|${items[0].id}`,
      source_id: source.id,
      base_version: null,
      data: { source_key: `${source.id}|2026-10-01|${items[0].id}`, done: true },
    });
    expect(denied.status).toBe(404);
    const nonCycle = (
      await request(owner, "/sources", { type: "note", title: "Nota fora do escopo", category_ids: [] })
    ).source;
    await grant(nonCycle.id);
    const s = await openCycleLocal({ userId: member.id, deviceId: randomUUID(), transport: transport(member).value });
    await s.sync();
    expect((await s.sources()).some((value) => value.id === nonCycle.id)).toBe(false);
    await s.close();
  }, 60_000);
  it("a concurrent revision stays in conflict and shared recovery keeps intent, successor and receipts", async () => {
    const { source, keys } = await fixture();
    await grant(source.id);
    const t = transport(member),
      deviceId = randomUUID(),
      store = await openCycleLocal({ userId: member.id, deviceId, transport: t.value });
    await store.sync();
    const oldVersion = (await store.documents()).find((d) => d.id === keys[0])!.version;
    const first = await store.write({
      type: "completion.set",
      id: keys[0],
      source_id: source.id,
      data: { source_key: keys[0], done: false },
    });
    await store.write({
      type: "completion.set",
      id: keys[0],
      source_id: source.id,
      data: { source_key: keys[0], done: true },
    });
    await request(owner, "/completion/toggle", { source_key: keys[0], done: false });
    await request(owner, "/completion/toggle", { source_key: keys[0], done: true });
    await store.sync();
    expect((await store.pending())[0]).toMatchObject({
      operationId: first.operation_id,
      baseVersion: oldVersion,
      problem: "conflict",
    });
    const review = await store.reviewRecovery(first.operation_id);
    expect(review.localAvailable).toBe(true);
    expect(review.canonical?.deleted).toBe(false);
    expect(review.intended?.deleted).toBe(true);
    await request(owner, "/completion/toggle", { source_key: keys[0], done: false });
    await expect(
      store.resolve({ operationId: first.operation_id, resolution: { token: review.token, choice: "local" } }),
    ).rejects.toThrow("stale_recovery_review");
    const fresh = await store.reviewRecovery(first.operation_id),
      result = await store.resolve({
        operationId: first.operation_id,
        resolution: { token: fresh.token, choice: "local" },
      });
    expect(result.operation_id).not.toBe(first.operation_id);
    expect((await store.pending())[1].dependsOn).toBe(result.operation_id);
    await store.sync();
    expect(await store.pending()).toEqual([]);
    expect(await doneFor(store, source.id)).toContain(keys[0]);
    expect(
      await h.db
        .prepare("SELECT COUNT(*) n FROM cycle_sync_receipts WHERE operation_id=?1")
        .bind(result.operation_id)
        .first(),
    ).toEqual({ n: 1 });
    expect(
      await h.db
        .prepare("SELECT COUNT(*) n FROM cycle_sync_receipts WHERE operation_id=?1")
        .bind(first.operation_id)
        .first(),
    ).toEqual({ n: 0 });
    const { db, vault } = await replica(deviceId),
      archiveId = `recovery:${first.operation_id}`;
    const archive = await vault.decrypt<{ choice: string }>(
      (await db.table("meta").get(archiveId)).value,
      "meta",
      archiveId,
    );
    expect(archive.choice).toBe("local");
    db.close();
    await store.close();
  }, 60_000);
});

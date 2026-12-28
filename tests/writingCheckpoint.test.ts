import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexedDB, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { Dexie } from "dexie";
import { openWritingLocal, WritingLocalError, type WritingLocalStore } from "../src/features/writing/local/store";
import { writingLocalNamespace } from "../src/features/writing/local/vault";
import type { WritingSyncDocument, WritingSyncOperation, WritingSyncResult } from "../shared/writing/sync";
import type { WritingSyncTransport } from "../src/features/writing/local/transport";
import { registrarSaidaDaPagina } from "../src/lib/saveOnExit";

const id = "00000000-0000-4000-8000-000000000001";
const userId = "checkpoint-account";
const content = (body: string, title = "Título sintético") => ({ title, body });
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function server() {
  let document: WritingSyncDocument = {
    resource: "page",
    id,
    version: 1,
    deleted: false,
    data: {
      id,
      user_id: userId,
      kind: "page",
      parent_id: null,
      title: "Anterior",
      body: "Servidor anterior",
      position: 0,
      updated_at: "2026-10-01T00:00:00Z",
    },
  };
  const receipts = new Map<string, WritingSyncResult>(),
    sent: WritingSyncOperation[] = [];
  let unavailable = false,
    loseResponse = false,
    account = userId;
  const transport: WritingSyncTransport = {
    async authenticate() {
      return account;
    },
    async pull() {
      if (unavailable) throw new WritingLocalError("http_503", 503);
      return {
        documents: [document],
        accessible_page_ids: [id],
        after: document.version,
        until: document.version,
        has_more: false,
      };
    },
    async push(operation) {
      sent.push(structuredClone(operation));
      const receipt = receipts.get(operation.operation_id);
      if (receipt) return { ...receipt, duplicate: true } as WritingSyncResult;
      if (operation.type !== "page.update" || document.deleted) throw new Error("fixture operation");
      if (operation.base_version !== document.version)
        return { status: "conflict", operation_id: operation.operation_id, current: document, proposed: operation };
      document = { ...document, version: document.version + 1, data: { ...document.data, ...operation.data } };
      const result: WritingSyncResult = {
        status: "applied",
        operation_id: operation.operation_id,
        resource: "page",
        id,
        version: document.version,
        duplicate: false,
      };
      receipts.set(operation.operation_id, result);
      if (loseResponse) {
        loseResponse = false;
        throw new WritingLocalError("http_503", 503);
      }
      return result;
    },
  };
  return {
    transport,
    sent,
    receipts,
    get document() {
      return document;
    },
    offline() {
      unavailable = true;
    },
    online() {
      unavailable = false;
    },
    loseNextResponse() {
      loseResponse = true;
    },
    account(value: string) {
      account = value;
    },
  };
}
let device: string, stores: WritingLocalStore[];
async function open(transport: WritingSyncTransport) {
  const store = await openWritingLocal({ userId, deviceId: device, transport });
  stores.push(store);
  return store;
}
async function raw() {
  const db = new Dexie(await writingLocalNamespace(userId, device));
  await db.open();
  return db;
}
beforeEach(() => {
  device = crypto.randomUUID();
  stores = [];
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  Dexie.dependencies.indexedDB = indexedDB;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores) await store.close();
  await Dexie.delete(await writingLocalNamespace(userId, device));
  vi.unstubAllGlobals();
});

describe("checkpoint cifrado do Caderno, inclusive sem Web Locks", () => {
  it("protege a recarga enquanto WebCrypto não confirmou a última edição local", async () => {
    const remote = server(),
      store = await open(remote.transport);
    await store.sync();
    const browser = new EventTarget();
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", new EventTarget());
    const entered = deferred(),
      release = deferred(),
      encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (algorithm, key, data) => {
      const entry = JSON.parse(new TextDecoder().decode(data as ArrayBuffer));
      if (entry.change?.data?.body === "Última edição sintética") {
        entered.resolve();
        await release.promise;
      }
      return encrypt(algorithm, key, data);
    });
    let unsaved = true;
    const remove = registrarSaidaDaPagina(
      () => {},
      () => unsaved,
    );
    const editing = store.checkpointContent(id, content("Última edição sintética")).then(() => {
      unsaved = false;
    });
    try {
      await entered.promise;
      expect((await store.pages())[0].body).toBe("Servidor anterior");
      const reload = new Event("beforeunload", { cancelable: true });
      expect(browser.dispatchEvent(reload)).toBe(false);
      expect(reload.defaultPrevented).toBe(true);
      release.resolve();
      await editing;
      expect(browser.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
      await store.close();
      const reopened = await open(remote.transport);
      expect((await reopened.pages())[0].body).toBe("Última edição sintética");
    } finally {
      release.resolve();
      await editing;
      remove();
    }
  });

  it("recupera na mesma IDB sob503 e coalesce só a própria cauda sem trocar identidade/dependência", async () => {
    const remote = server(),
      store = await open(remote.transport);
    await store.sync();
    remote.offline();
    const first = await store.checkpointContent(id, content("MARCADOR local"));
    const db = await raw();
    const initial = await db.table("outbox").toArray();
    const second = await store.checkpointContent(id, content("MARCADOR mais recente"), first.operation_id);
    const rows = await db.table("outbox").toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].sequence).toBe(initial[0].sequence);
    expect(second.operation_id).toBe(first.operation_id);
    expect(rows[0].value.iv).not.toEqual(initial[0].value.iv);
    const queue = await store.pending();
    expect(queue[0]).toMatchObject({ baseVersion: 1, dependsOn: null, wire: null, receiptVersion: null });
    const bytes = new TextDecoder().decode(rows[0].value.body);
    expect(bytes).not.toContain("MARCADOR");
    expect(JSON.stringify(rows)).not.toContain("MARCADOR");
    db.close();
    await store.close();
    const reopened = await open(remote.transport);
    await expect(reopened.sync()).rejects.toThrow("http_503");
    expect((await reopened.pages())[0]).toMatchObject({ title: "Título sintético", body: "MARCADOR mais recente" });
    expect(remote.document.data?.body).toBe("Servidor anterior");
  });

  it("nunca coalesce operações estruturais ou cauda de outra aba/editor", async () => {
    const remote = server(),
      a = await open(remote.transport);
    await a.sync();
    const b = await open(remote.transport);
    const first = await a.checkpointContent(id, content("A"));
    const other = await b.checkpointContent(id, content("B"));
    const last = await a.checkpointContent(id, content("A2"), first.operation_id);
    expect(last.operation_id).not.toBe(first.operation_id);
    await a.write({ type: "page.update", id, data: { position: 7 } });
    const afterMove = await a.checkpointContent(id, content("A3"), last.operation_id);
    const queue = await a.pending();
    expect(queue).toHaveLength(5);
    expect(queue[1].dependsOn).toBe(first.operation_id);
    expect(queue[2].dependsOn).toBe(other.operation_id);
    expect(queue[3].change).toMatchObject({ data: { position: 7 } });
    expect(queue[4].operationId).toBe(afterMove.operation_id);
  });

  it("congela wire após resposta perdida, cria sucessora e retry mantém payload/idempotência", async () => {
    const remote = server(),
      store = await open(remote.transport);
    await store.sync();
    const first = await store.checkpointContent(id, content("primeiro"));
    remote.loseNextResponse();
    await expect(store.sync()).rejects.toThrow("http_503");
    const frozen = (await store.pending())[0].wire;
    const next = await store.checkpointContent(id, content("sucessor"), first.operation_id);
    expect(next.operation_id).not.toBe(first.operation_id);
    expect((await store.pending())[0].wire).toEqual(frozen);
    expect((await store.pending())[1].dependsOn).toBe(first.operation_id);
    await store.sync();
    expect(remote.sent[0]).toEqual(remote.sent[1]);
    expect(remote.sent[2].base_version).toBe(2);
    expect(remote.receipts.size).toBe(2);
    expect(remote.document.data?.body).toBe("sucessor");
    expect(await store.pending()).toEqual([]);
  });

  it.each(["checkpoint", "freeze"])(
    "revalida atomicamente quando %s prepara cifra antes da outra aba",
    async (delayed) => {
      const remote = server(),
        a = await open(remote.transport);
      await a.sync();
      const b = await open(remote.transport);
      const first = await a.checkpointContent(id, content("primeiro"));
      const entered = deferred(),
        release = deferred();
      const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
      let held = false;
      vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (algorithm, key, data) => {
        const entry = JSON.parse(new TextDecoder().decode(data as ArrayBuffer));
        if (
          !held &&
          entry.operationId === first.operation_id &&
          (delayed === "freeze" ? !!entry.wire : entry.change?.data?.body === "segundo")
        ) {
          held = true;
          entered.resolve();
          await release.promise;
        }
        return encrypt(algorithm, key, data);
      });
      if (delayed === "checkpoint") {
        const editing = a.checkpointContent(id, content("segundo"), first.operation_id);
        await entered.promise;
        remote.loseNextResponse();
        await expect(b.sync()).rejects.toThrow("http_503");
        release.resolve();
        await editing;
        expect((await a.pending())[0].wire?.type).toBe("page.update");
        expect((await a.pending())[0].change).toMatchObject({ data: { body: "primeiro" } });
        await a.sync();
        expect(remote.document.data?.body).toBe("segundo");
      } else {
        const sending = b.sync();
        await entered.promise;
        await a.checkpointContent(id, content("segundo"), first.operation_id);
        release.resolve();
        await sending;
        expect(remote.sent[0]).toMatchObject({ operation_id: first.operation_id, data: { body: "segundo" } });
        expect(remote.receipts.size).toBe(1);
      }
    },
  );

  it("duas escritas simultâneas sem locks preservam ambas e a dependência", async () => {
    const remote = server(),
      a = await open(remote.transport);
    await a.sync();
    const b = await open(remote.transport);
    await Promise.all([a.checkpointContent(id, content("aba A")), b.checkpointContent(id, content("aba B"))]);
    const queue = await a.pending();
    expect(queue).toHaveLength(2);
    expect(queue[1].dependsOn).toBe(queue[0].operationId);
    await a.sync();
    expect(remote.receipts.size).toBe(2);
    expect(remote.document.data?.body).toBe((queue[1].change as { data: { body: string } }).data.body);
  });

  it("close durante WebCrypto rejeita o commit tardio e não grava na conta seguinte", async () => {
    const remote = server(),
      a = await open(remote.transport);
    await a.sync();
    const entered = deferred(),
      release = deferred(),
      encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (algorithm, key, data) => {
      const entry = JSON.parse(new TextDecoder().decode(data as ArrayBuffer));
      if (entry.change?.data?.body === "A em curso") {
        entered.resolve();
        await release.promise;
      }
      return encrypt(algorithm, key, data);
    });
    const editing = a.checkpointContent(id, content("A em curso")),
      rejected = expect(editing).rejects.toThrow("closed");
    await entered.promise;
    await a.close();
    const bId = "account-B",
      b = await openWritingLocal({ userId: bId, deviceId: device, transport: remote.transport });
    stores.push(b);
    try {
      release.resolve();
      await rejected;
      expect(await b.pending()).toEqual([]);
      expect(await b.pages()).toEqual([]);
      const reopened = await open(remote.transport);
      expect(await reopened.pending()).toEqual([]);
      expect((await reopened.pages())[0].body).toBe("Servidor anterior");
    } finally {
      await b.close();
      await Dexie.delete(await writingLocalNamespace(bId, device));
    }
  });

  it("close aborta envio em curso e resposta tardia não confirma recibo local", async () => {
    const remote = server(),
      entered = deferred(),
      release = deferred();
    let signal: AbortSignal | undefined;
    const transport: WritingSyncTransport = {
      ...remote.transport,
      push: async (operation, requestSignal) => {
        signal = requestSignal;
        entered.resolve();
        await release.promise;
        // Simulate a server response that arrives despite cancellation.
        return remote.transport.push(operation, requestSignal);
      },
    };
    const a = await open(transport);
    await a.sync();
    const first = await a.checkpointContent(id, content("A enviada"));
    const sending = a.sync(),
      rejected = expect(sending).rejects.toThrow("closed");
    await entered.promise;
    await a.close();
    expect(signal?.aborted).toBe(true);
    release.resolve();
    await rejected;
    const reopened = await open(remote.transport),
      pending = await reopened.pending();
    expect(pending[0]).toMatchObject({
      operationId: first.operation_id,
      receiptVersion: null,
      wire: { data: { body: "A enviada" } },
    });
    await reopened.sync();
    expect(await reopened.pending()).toEqual([]);
    expect(remote.receipts.size).toBe(1);
  });

  it("recibo revalida sucessora criada enquanto sua cifra está em curso", async () => {
    const remote = server(),
      a = await open(remote.transport);
    await a.sync();
    const b = await open(remote.transport);
    const first = await a.checkpointContent(id, content("primeiro"));
    const entered = deferred(),
      release = deferred();
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    let held = false;
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (algorithm, key, data) => {
      const entry = JSON.parse(new TextDecoder().decode(data as ArrayBuffer));
      if (!held && entry.operationId === first.operation_id && entry.receiptVersion === 2) {
        held = true;
        entered.resolve();
        await release.promise;
      }
      return encrypt(algorithm, key, data);
    });
    const sending = b.sync();
    await entered.promise;
    const next = await a.checkpointContent(id, content("durante recibo"), first.operation_id);
    expect(next.operation_id).not.toBe(first.operation_id);
    release.resolve();
    await sending;
    expect(remote.sent[1]).toMatchObject({ base_version: 2, data: { body: "durante recibo" } });
    expect(await a.pending()).toEqual([]);
  });

  it("erro/revogação permanece bloqueado e conteúdo posterior não substitui a operação rejeitada", async () => {
    const remote = server(),
      transport = {
        ...remote.transport,
        push: async () => {
          throw new WritingLocalError("not_found", 404);
        },
      };
    const store = await open(transport);
    await store.sync();
    const first = await store.checkpointContent(id, content("rejeitado"));
    await store.sync();
    const next = await store.checkpointContent(id, content("posterior"), first.operation_id);
    const queue = await store.pending();
    expect(queue).toHaveLength(2);
    expect(queue[0]).toMatchObject({ problem: "not_found", change: { data: { body: "rejeitado" } } });
    expect(queue[1]).toMatchObject({ operationId: next.operation_id, dependsOn: first.operation_id });
    expect(await store.status()).toMatchObject({ blocked: 1, pending: 2 });
  });

  it("delete estrutural não é reescrito e página excluída não recebe checkpoint falso", async () => {
    const remote = server(),
      store = await open(remote.transport);
    await store.sync();
    const first = await store.checkpointContent(id, content("antes de excluir"));
    await store.write({ type: "page.delete", id });
    await expect(store.checkpointContent(id, content("depois"), first.operation_id)).rejects.toThrow("not_found");
    expect((await store.pending()).map((entry) => entry.change.type)).toEqual(["page.update", "page.delete"]);
    expect(await store.pages()).toEqual([]);
  });

  it("não grava acima dos limites, réplica não pronta ou conta autenticada diferente", async () => {
    const remote = server(),
      store = await open(remote.transport);
    await expect(store.checkpointContent(id, content("sem réplica"))).rejects.toThrow("initial_sync_required");
    await store.sync();
    await expect(store.checkpointContent(id, content("x".repeat(100001)))).rejects.toThrow();
    await expect(store.checkpointContent(id, content("válido", "x".repeat(161)))).rejects.toThrow();
    expect(await store.pending()).toEqual([]);
    await store.checkpointContent(id, content("local"));
    remote.account("outra conta");
    await expect(store.sync()).rejects.toThrow("account_mismatch");
    expect(remote.sent).toEqual([]);
  });

  it.each(["QuotaExceededError", "AbortError"])("falha %s não confirma nem substitui revisão durável", async (name) => {
    const remote = server(),
      store = await open(remote.transport);
    await store.sync();
    const first = await store.checkpointContent(id, content("durável"));
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("local failure", name);
    });
    await expect(store.checkpointContent(id, content("não durável"), first.operation_id)).rejects.toThrow();
    put.mockRestore();
    expect((await store.pages())[0].body).toBe("durável");
  });

  it("sucesso do request seguido de abort da transação não confirma checkpoint", async () => {
    const remote = server(),
      store = await open(remote.transport);
    await store.sync();
    const first = await store.checkpointContent(id, content("durável"));
    const original = IDBObjectStore.prototype.put;
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      const request = original.apply(this, args);
      if (this.name === "outbox") request.addEventListener("success", () => this.transaction.abort());
      return request;
    });
    await expect(store.checkpointContent(id, content("request sem commit"), first.operation_id)).rejects.toThrow();
    put.mockRestore();
    expect((await store.pages())[0].body).toBe("durável");
  });

  it("recusa ciphertext danificado em vez de alegar checkpoint salvo", async () => {
    const remote = server(),
      store = await open(remote.transport);
    await store.sync();
    const db = await raw(),
      row = await db.table("docs").get(id);
    new Uint8Array(row.value.body)[0] ^= 1;
    await db.table("docs").put(row);
    db.close();
    await expect(store.checkpointContent(id, content("novo"))).rejects.toThrow("unreadable_local_data");
    expect(await store.pending()).toEqual([]);
  });
});

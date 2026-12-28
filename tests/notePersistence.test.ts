// Node keeps the Worker harness file URLs; a DOM hosts the real React hooks.
import { indexedDB, IDBKeyRange } from "fake-indexeddb";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID, webcrypto } from "node:crypto";
import { Dexie } from "dexie";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { openNoteLocal, type NoteLocalStore } from "../src/features/note/local/store";
import { noteLocalNamespace } from "../src/features/note/local/vault";
import { useAddItem, useUpdateItem } from "../src/lib/sources";

await vi.hoisted(async () => {
  const { Window } = await import("happy-dom");
  const window = new Window();
  for (const key of ["window", "document", "navigator", "localStorage", "HTMLElement", "CustomEvent", "Event"]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === "window" ? window : (window as any)[key],
    });
  }
});
const connection = vi.hoisted(() => ({ runtime: null as any }));
vi.mock("../src/lib/notes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/notes")>()),
  useNoteConnection: () => ({ runtime: connection.runtime }),
}));
vi.mock("../src/lib/auth", () => ({ useAuth: () => ({ data: undefined }) }));
Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: indexedDB });
Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, value: IDBKeyRange });
Dexie.dependencies.indexedDB = indexedDB;
Dexie.dependencies.IDBKeyRange = IDBKeyRange;
Object.defineProperty(globalThis, "crypto", { configurable: true, value: webcrypto });
let h: Harness, user: TestUser, root: Root, host: HTMLDivElement;
let add: ReturnType<typeof useAddItem>, update: ReturnType<typeof useUpdateItem>;
let qc: QueryClient;
function Probe({ sourceId }: { sourceId: string }) {
  add = useAddItem(sourceId);
  update = useUpdateItem(sourceId);
  return null;
}
async function mount(source: any) {
  qc = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  qc.setQueryData(["sources"], { sources: [{ ...source, items: [] }] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe, { sourceId: source.id }))),
  );
}
async function unmount() {
  await act(async () => root.unmount());
  host.remove();
  qc.clear();
}
const req = async (method: string, path: string, body?: unknown) => {
  const result = await h.request(user.token, method, `/api${path}`, body, { "X-Note-Account": user.id });
  expect(result.status, JSON.stringify(result.json)).toBeLessThan(300);
  return result.json;
};
beforeAll(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  h = await makeHarness({ CONTENT_KEK: Buffer.alloc(32, 27).toString("base64") });
  user = await h.createUser("Nota retry sintética");
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});

it("HTTP lost response replays one item, then updates that ID to the latest revision", async () => {
  connection.runtime = null;
  const source = (await req("POST", "/sources", { type: "note", title: "Retry HTTP" })).source;
  await mount(source);
  const calls: any[] = [];
  let lose = true;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    calls.push({ method: init.method, body, keepalive: init.keepalive });
    const result = await h.request(user.token, init.method!, url, body);
    if (lose) {
      lose = false;
      throw new Error("response lost after commit");
    }
    return new Response(JSON.stringify(result.json), {
      status: result.status,
      headers: { "Content-Type": "application/json" },
    });
  });
  const first = {
    request_id: randomUUID(),
    kind: "note",
    title: "Primeira",
    payload: { body: "Primeira revisão" },
    keepalive: true,
  };
  await act(async () => {
    await expect(add.mutateAsync(first)).rejects.toThrow("response lost");
  });
  let replay: any;
  await act(async () => {
    replay = await add.mutateAsync(first);
  });
  expect(replay.local).toBe(false);
  expect(replay.item.payload.body).toBe("Primeira revisão");
  await act(async () => {
    await update.mutateAsync({
      itemId: replay.item.id,
      title: "Última",
      payload: { body: "Última revisão" },
      keepalive: true,
    });
  });
  const final = (await req("GET", "/sources?include_retired=1")).sources.find((s: any) => s.id === source.id);
  expect(final.items).toHaveLength(1);
  expect(final.items[0]).toMatchObject({ id: replay.item.id, payload: { body: "Última revisão" } });
  expect(calls.every((call) => call.keepalive)).toBe(true);
  expect(calls[0].body.request_id).toBe(calls[1].body.request_id);
  expect(calls.every((call) => !("keepalive" in call.body) && !("noteLocalId" in call.body))).toBe(true);
  await unmount();
  vi.unstubAllGlobals();
});

it("local lost acknowledgement reuses one encrypted intent and serializes revisions through real sync receipts", async () => {
  const source = (await req("POST", "/sources", { type: "note", title: "Retry local" })).source;
  const deviceId = randomUUID();
  let unavailable = false,
    lostPush = true;
  const transport = {
    authenticate: async () => user.id,
    pull: async (query: any) => {
      if (unavailable) throw new Error("sync503");
      return req("POST", "/note/sync/pull", query);
    },
    push: async (operation: any) => {
      const result = await req("POST", "/note/sync/push", operation);
      if (lostPush) {
        lostPush = false;
        throw new Error("sync response lost");
      }
      return result;
    },
  };
  let store: NoteLocalStore = await openNoteLocal({ userId: user.id, deviceId, transport });
  await store.sync();
  let loseLocal = true;
  connection.runtime = {
    store: async () => store,
    isNoteSource: async (id: string) => (await store.sources()).some((s) => s.id === id),
    write: async (change: any) => {
      const receipt = await store.write(change);
      if (loseLocal) {
        loseLocal = false;
        throw new Error("local acknowledgement lost");
      }
      return receipt;
    },
  };
  await mount(source);
  const localId = randomUUID(),
    first = {
      request_id: localId,
      noteLocalId: localId,
      kind: "note",
      title: "Primeira",
      payload: { body: "Primeira local" },
    };
  await act(async () => {
    await expect(add.mutateAsync(first)).rejects.toThrow("acknowledgement lost");
  });
  let replay: any;
  await act(async () => {
    replay = await add.mutateAsync(first);
  });
  expect(replay).toMatchObject({ local: true, item: { id: localId, payload: { body: "Primeira local" } } });
  expect(await store.pending()).toHaveLength(1);
  await act(async () => {
    await update.mutateAsync({ itemId: localId, title: "Última", payload: { body: "Última local" } });
  });
  const pending = await store.pending();
  expect(pending).toHaveLength(2);
  expect(pending[1].dependsOn).toBe(pending[0].operationId);
  const namespace = await noteLocalNamespace(user.id, deviceId),
    raw = new Dexie(namespace);
  raw.version(1).stores({ meta: "id", docs: "key", outbox: "++sequence,&operationId,key" });
  await raw.open();
  expect(JSON.stringify(await raw.table("outbox").toArray())).not.toContain("Primeira local");
  expect(JSON.stringify(await raw.table("outbox").toArray())).not.toContain("Última local");
  raw.close();
  unavailable = true;
  await expect(store.sync()).rejects.toThrow("sync503");
  await store.close();
  store = await openNoteLocal({ userId: user.id, deviceId, transport });
  expect((await store.sources()).find((s) => s.id === source.id)?.items).toMatchObject([
    { id: localId, payload: { body: "Última local" } },
  ]);
  unavailable = false;
  await expect(store.sync()).rejects.toThrow("sync response lost");
  const lost = await store.pending();
  expect(lost[0].wire?.operation_id).toBe(pending[0].operationId);
  await store.sync();
  expect(await store.pending()).toHaveLength(0);
  const final = (await req("GET", "/sources?include_retired=1")).sources.find((s: any) => s.id === source.id);
  expect(final.items).toHaveLength(1);
  expect(final.items[0]).toMatchObject({ id: localId, payload: { body: "Última local" } });
  const receipt = await req("POST", "/note/sync/push", lost[0].wire);
  expect(receipt).toMatchObject({ duplicate: true, operation_id: pending[0].operationId });
  await unmount();
  await store.close();
  connection.runtime = null;
});

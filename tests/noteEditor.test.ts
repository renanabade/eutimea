// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoteSource } from "../src/features/source/NoteSource";
import type { SourceWithItems } from "../src/lib/sources";

const io = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), local: false }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../src/lib/sources", () => ({
  useAddItem: () => ({ mutateAsync: io.add }),
  useUpdateItem: () => ({ mutateAsync: io.update }),
}));
vi.mock("../src/lib/notes", () => ({
  useNoteConnection: () => ({ runtime: io.local ? {} : null, state: { ready: io.local } }),
}));

let root: Root, host: HTMLDivElement;
const source: SourceWithItems = {
  id: "synthetic-note",
  user_id: "synthetic",
  type: "note",
  title: "Nota sintética",
  icon: null,
  color: null,
  config: {},
  position: 0,
  hidden: false,
  category_ids: [],
  scenario_id: null,
  items: [],
};
type Request = { body: any; resolve: (body?: string) => void; reject: () => void };
let requests: Request[], server: { id: string; body: string }[];
const field = () => host.querySelector("textarea")!;
const status = () => host.querySelector(".src-write-status")!.textContent;
async function change(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), value);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function blur() {
  await act(async () => field().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
}
async function ack(n: number, body?: string) {
  await act(async () => requests[n]!.resolve(body));
}
async function tick(ms = 700) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function reload() {
  const event = new Event("beforeunload", { cancelable: true });
  await act(async () => window.dispatchEvent(event));
  return event.defaultPrevented;
}
beforeEach(async () => {
  vi.useFakeTimers();
  io.local = false;
  requests = [];
  server = [];
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  io.add.mockReset().mockImplementation(
    (body) =>
      new Promise((resolve, reject) => {
        requests.push({
          body,
          reject: () => reject(new Error("synthetic failure")),
          resolve: (replayBody) => {
            const id = body.request_id ?? `unkeyed-${requests.indexOf(request)}`;
            let item = server.find((item) => item.id === id);
            if (!item) {
              item = { id, body: replayBody ?? body.payload.body };
              server.push(item);
            }
            resolve({ item: { id: item.id, payload: { body: item.body } }, local: io.local });
          },
        });
        const request = requests.at(-1)!;
      }),
  );
  io.update.mockReset().mockImplementation(
    (body) =>
      new Promise((resolve, reject) => {
        requests.push({
          body,
          reject: () => reject(new Error("synthetic failure")),
          resolve: () => {
            const item = server.find((item) => item.id === body.itemId)!;
            item.body = body.payload.body;
            resolve({ item: { id: item.id, payload: { body: item.body } }, local: io.local });
          },
        });
      }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(NoteSource, { source })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("protects reload before debounce and until the latest local revision is acknowledged", async () => {
  io.local = true;
  await act(async () => root.render(createElement(NoteSource, { source })));
  expect(await reload()).toBe(false);
  await change("Primeira local");
  expect(await reload()).toBe(true);
  expect(requests).toHaveLength(1);
  await change("Última antes da recarga");
  expect(await reload()).toBe(true);
  await ack(0);
  expect(await reload()).toBe(true);
  await ack(1);
  expect(status()).toBe("source.note.savedLocal");
  expect(await reload()).toBe(false);
  expect(server).toEqual([{ id: requests[0]!.body.request_id, body: "Última antes da recarga" }]);
});

it("keeps reload protected after failure, including clearing a previously saved note", async () => {
  await change("Inicial");
  await blur();
  await ack(0);
  await change("");
  expect(await reload()).toBe(true);
  await act(async () => requests[1]!.reject());
  expect(await reload()).toBe(true);
  await ack(2);
  expect(await reload()).toBe(false);
  expect(server[0]!.body).toBe("");
});

it("shares first creation across repeated blur and timer, then saves the latest revision on that item", async () => {
  await change("Primeira revisão");
  await blur();
  await change("Última revisão");
  await blur();
  await tick();
  expect(requests).toHaveLength(1);
  await ack(0);
  expect(field().value).toBe("Última revisão");
  expect(status()).toBe("source.note.saving");
  expect(requests).toHaveLength(2);
  await ack(1);
  expect(server).toEqual([{ id: requests[0]!.body.request_id, body: "Última revisão" }]);
  expect(status()).toBe("source.note.saved");
});

it("marks the draft unsaved while typing before the debounce fires", async () => {
  await change("Digitando");
  expect(status()).toBe("source.note.unsaved");
  expect(requests).toHaveLength(0);
  await tick();
  expect(status()).toBe("source.note.saving");
  await ack(0);
  expect(status()).toBe("source.note.saved");
});

it("does not acknowledge a newer draft when the first response arrives before its debounce", async () => {
  await change("Primeira");
  await blur();
  await change("Nova ainda digitando");
  await ack(0);
  expect(status()).toBe("source.note.saving");
  expect(field().value).toBe("Nova ainda digitando");
  await tick();
  await ack(1);
  expect(server[0]!.body).toBe("Nova ainda digitando");
});

it("serializes updates including clearing a previously created note", async () => {
  await change("Inicial");
  await blur();
  await ack(0);
  await change("Intermediária");
  await blur();
  await change("");
  await blur();
  expect(requests).toHaveLength(2);
  await ack(1);
  await ack(2);
  expect(server).toHaveLength(1);
  expect(server[0]!.body).toBe("");
});

it("retains the draft after failure and retries the original identity before updating the latest body", async () => {
  await change("Original");
  await blur();
  await change("Última durante falha");
  await blur();
  await act(async () => requests[0]!.reject());
  expect(field().value).toBe("Última durante falha");
  expect(status()).toContain("source.note.saveError");
  await tick();
  expect(requests).toHaveLength(1);
  await act(async () => host.querySelector("button")!.click());
  expect(requests[1]!.body.request_id).toBe(requests[0]!.body.request_id);
  expect(requests[1]!.body.payload.body).toBe("Original");
  await ack(1);
  expect(status()).toBe("source.note.saving");
  await ack(2);
  expect(server).toEqual([{ id: requests[0]!.body.request_id, body: "Última durante falha" }]);
});

it("replays a lost create response and recognizes its old revision before saving the newer draft", async () => {
  await change("Original");
  await blur();
  server.push({ id: requests[0]!.body.request_id, body: "Original" });
  await act(async () => requests[0]!.reject());
  await change("Recuperada");
  await blur();
  await ack(1);
  expect(status()).toBe("source.note.saving");
  await ack(2);
  expect(server).toHaveLength(1);
  expect(server[0]!.body).toBe("Recuperada");
});

it("keeps an unacknowledged update editable and retries after failure without new creation", async () => {
  await change("Inicial");
  await blur();
  await ack(0);
  await change("Revisão");
  await blur();
  await change("Mais recente");
  await act(async () => requests[1]!.reject());
  await blur();
  await ack(2);
  expect(requests[2]!.body.itemId).toBe(server[0]!.id);
  expect(server).toHaveLength(1);
  expect(server[0]!.body).toBe("Mais recente");
});

it("acknowledges a local revision as local and keeps that creation path stable through retry", async () => {
  io.local = true;
  await act(async () => root.render(createElement(NoteSource, { source })));
  await change("Local");
  await blur();
  const localId = requests[0]!.body.noteLocalId;
  expect(localId).toBeTruthy();
  await act(async () => requests[0]!.reject());
  io.local = false;
  await act(async () => root.render(createElement(NoteSource, { source })));
  await change("Local nova");
  await blur();
  expect(requests[1]!.body.noteLocalId).toBe(localId);
  io.local = true;
  await ack(1);
  await ack(2);
  expect(status()).toBe("source.note.savedLocal");
  expect(server[0]!.body).toBe("Local nova");
});

it("shares background and pagehide with in-flight creation and flushes the latest revision", async () => {
  await change("Inicial");
  await blur();
  await change("Saída");
  await act(async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(requests).toHaveLength(1);
  await ack(0);
  await ack(1);
  expect(server).toHaveLength(1);
  expect(server[0]!.body).toBe("Saída");
  // visibilitychange = ordinary fetch (confirmation); pagehide/unload = keepalive.
  expect(requests.some((r) => r.body.keepalive === true)).toBe(true);
  expect(requests.some((r) => r.body.remote === true)).toBe(true);
});

it("starts a first save on pagehide and reuses it on unmount without another creation", async () => {
  await change("Despedida");
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  await act(async () => root.render(null));
  expect(requests).toHaveLength(1);
  await ack(0);
  expect(server).toHaveLength(1);
  expect(server[0]!.body).toBe("Despedida");
  expect(requests[0]!.body.keepalive).toBe(true);
});

it("flushes a draft on normal navigation and never creates an untouched blank note", async () => {
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(requests).toHaveLength(0);
  await change("Navegação");
  await act(async () => root.render(null));
  await ack(0);
  expect(server[0]!.body).toBe("Navegação");
});

it("does not invent a remote save receipt for a body loaded from a pending local replica", async () => {
  await act(async () => root.render(null));
  io.local = true;
  const loaded = {
    ...source,
    items: [
      {
        id: "local-pending",
        source_id: source.id,
        user_id: source.user_id,
        kind: "note",
        title: "Local carregada",
        payload: { body: "Ainda apenas neste dispositivo" },
        position: 0,
        hidden: false,
      },
    ],
  };
  await act(async () => root.render(createElement(NoteSource, { source: loaded })));
  expect(field().value).toBe("Ainda apenas neste dispositivo");
  expect(status()).toBe("");
});

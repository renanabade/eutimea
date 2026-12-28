// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceWithItems } from "../src/lib/sources";
import { NoteSource } from "../src/features/source/NoteSource";

const operations = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn() }));
// Domain I/O is the boundary; the real editor mounts and receives asynchronous source data.
vi.mock("../src/lib/sources", () => ({
  useAddItem: () => ({ mutateAsync: operations.add }),
  useUpdateItem: () => ({ mutateAsync: operations.update }),
}));
vi.mock("../src/lib/notes", () => ({ useNoteConnection: () => ({ runtime: null, state: { ready: false } }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const source: SourceWithItems = {
  id: "note-source",
  user_id: "owner",
  type: "note",
  title: "Nota sintética",
  icon: null,
  color: null,
  config: {},
  position: 0,
  hidden: false,
  items: [],
};
const item = {
  id: "existing-item",
  source_id: source.id,
  user_id: "owner",
  kind: "note",
  title: "Primeira linha",
  payload: { body: "Corpo preexistente" },
  position: 0,
  hidden: false,
};
let root: Root | undefined, host: HTMLDivElement;
async function render(value: SourceWithItems) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(createElement(NoteSource, { source: value })));
  return host.querySelector("textarea")!;
}
async function type(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.clearAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
});
describe("NOTA-001: editor mounted before hydration", () => {
  it("shows the received body, and the next edit updates the same item", async () => {
    vi.useFakeTimers();
    operations.update.mockResolvedValue({});
    const field = await render(source);
    expect(field.value).toBe("");
    await render({ ...source, items: [item] });
    expect(field.value).toBe("Corpo preexistente");
    await type(field, "Edição posterior");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(operations.update).toHaveBeenCalledWith({
      itemId: "existing-item",
      title: "Edição posterior",
      payload: { body: "Edição posterior" },
      keepalive: false,
      remote: false,
    });
    expect(operations.add).not.toHaveBeenCalled();
  });
  it("the arrival of the body does not overwrite a dirty draft", async () => {
    vi.useFakeTimers();
    const field = await render(source);
    await type(field, "Rascunho em edição");
    expect(field.value).toBe("Rascunho em edição");
    await render({ ...source, items: [item] });
    expect(field.value).toBe("Rascunho em edição");
  });
  it("adopts the hydrated local revision of the same item when there has been no edit yet", async () => {
    const field = await render({ ...source, items: [item] });
    await render({ ...source, items: [{ ...item, payload: { body: "Última revisão local recuperada" } }] });
    expect(field.value).toBe("Última revisão local recuperada");
  });
  it("a shorter late HTTP response does not erase the longer local hydration", async () => {
    const field = await render({ ...source, items: [{ ...item, payload: { body: "A".repeat(1500) } }] });
    expect(field.value.length).toBe(1500);
    await render({ ...source, items: [{ ...item, payload: { body: "Curto remoto" } }] });
    expect(field.value.length).toBe(1500);
  });
  it("hydration does not swap an identity already adopted", async () => {
    const field = await render({ ...source, items: [item] });
    await render({ ...source, items: [{ ...item, id: "another-item", payload: { body: "Outro item" } }] });
    expect(field.value).toBe("Corpo preexistente");
  });
  it("a received revision does not overwrite the already confirmed write", async () => {
    vi.useFakeTimers();
    operations.update.mockResolvedValue({
      item: { ...item, payload: { body: "Minha edição confirmada" } },
      local: true,
    });
    const field = await render({ ...source, items: [item] });
    await type(field, "Minha edição confirmada");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    await render({ ...source, items: [{ ...item, payload: { body: "Revisão recebida depois" } }] });
    expect(field.value).toBe("Minha edição confirmada");
  });
});

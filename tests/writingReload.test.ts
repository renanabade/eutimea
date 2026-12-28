// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NotePage } from "../shared/types";

const io = vi.hoisted(() => ({ checkpoint: vi.fn(), flush: vi.fn(), pages: [] as NotePage[] }));
const page: NotePage = {
  id: "reload-page",
  user_id: "reload-account",
  kind: "page",
  parent_id: null,
  title: "Título sintético",
  body: "Corpo sintético",
  position: 0,
  updated_at: "2026-10-01T00:00:00Z",
};
// Delay the save boundary; the real editor's input handler and exit hook decide whether
// the last edit is protected, including before React can render its saving status.
vi.mock("../src/lib/writing", () => ({
  useNotePages: () => ({ data: io.pages, isLoading: false }),
  useNoteContentCheckpoint: () => ({ checkpoint: io.checkpoint, flush: io.flush, isCurrent: () => true }),
  useWritingConnection: () => ({ runtime: null, state: { blocked: 0 } }),
  useCreateNotePage: () => ({ isError: false, isPending: false }),
  useUpdateNotePage: () => ({}),
  useDeleteNotePage: () => ({}),
  marcarEditorAberto: () => {},
}));
vi.mock("../src/lib/auth", () => ({ useAuth: () => ({ data: { id: "reload-account" } }) }));
vi.mock("../src/lib/categories", () => ({ useCategories: () => ({ data: [] }) }));
vi.mock("../src/lib/useMediaQuery", () => ({ useMediaQuery: () => false }));
vi.mock("../src/lib/writingPins", () => ({ useWritingPins: () => ({ pinnedIds: [], isPinned: () => false }) }));
vi.mock("@tanstack/react-router", () => ({ useSearch: () => ({ page: "reload-page" }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../src/features/onboarding/FirstActionGuide", () => ({
  useFirstAction: () => null,
  FirstActionGuide: () => null,
}));
const { WritingPage } = await import("../src/features/writing/WritingPage");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root, host: HTMLDivElement;
function deferred() {
  let resolve!: (page: NotePage) => void, reject!: (error: Error) => void;
  const promise = new Promise<NotePage>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function editTitle(value: string) {
  const input = host.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function reload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
beforeEach(async () => {
  io.pages = [page];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(WritingPage)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("adopts the hydrated local title and body before editing and saves using the recovered body", async () => {
  io.pages = [{ ...page, title: "Título local recuperado", body: "Corpo local recuperado" }];
  await act(async () => root.render(createElement(WritingPage)));
  expect(host.querySelector("textarea")!.value).toBe("Título local recuperado");
  expect(host.querySelector(".wr-doc")!.textContent).toBe("Corpo local recuperado");
  expect(io.checkpoint).not.toHaveBeenCalled();
  expect(reload()).toBe(false);
  io.checkpoint.mockImplementation(async (data: { title: string; body: string }) => ({ ...page, ...data }));
  await act(async () => editTitle("Título editado"));
  expect(io.checkpoint).toHaveBeenCalledWith({ title: "Título editado", body: "Corpo local recuperado" });
});

it("does not adopt received data after typing, including after confirmation of its own write", async () => {
  const saved = deferred();
  io.checkpoint.mockReturnValueOnce(saved.promise);
  await act(async () => editTitle("Título em edição"));
  io.pages = [{ ...page, title: "Título recebido", body: "Corpo recebido" }];
  await act(async () => root.render(createElement(WritingPage)));
  expect(host.querySelector("textarea")!.value).toBe("Título em edição");
  expect(host.querySelector(".wr-doc")!.textContent).toBe("Corpo sintético");
  await act(async () => saved.resolve({ ...page, title: "Título em edição" }));
  io.pages = [{ ...page, title: "Outro título recebido", body: "Outro corpo recebido" }];
  await act(async () => root.render(createElement(WritingPage)));
  expect(host.querySelector("textarea")!.value).toBe("Título em edição");
  expect(host.querySelector(".wr-doc")!.textContent).toBe("Corpo sintético");
});

it("protects the first keystroke immediately and releases only after confirming the last edit", async () => {
  const first = deferred(),
    last = deferred();
  io.checkpoint.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
  expect(reload()).toBe(false);
  await act(async () => {
    editTitle("Primeira edição");
    expect(reload()).toBe(true);
    editTitle("Última edição");
  });
  await act(async () => first.resolve({ ...page, title: "Primeira edição" }));
  expect(reload()).toBe(true);
  await act(async () => last.resolve({ ...page, title: "Última edição" }));
  expect(reload()).toBe(false);
});

it("keeps the protection after a local failure and releases it when the next edit saves", async () => {
  const failed = deferred(),
    next = deferred();
  io.checkpoint.mockReturnValueOnce(failed.promise).mockReturnValueOnce(next.promise);
  await act(async () => editTitle("Edição sem commit"));
  await act(async () => failed.reject(new Error("quota")));
  expect(reload()).toBe(true);
  await act(async () => editTitle("Edição confirmada"));
  await act(async () => next.resolve({ ...page, title: "Edição confirmada" }));
  expect(reload()).toBe(false);
  await act(async () => root.unmount());
  expect(reload()).toBe(false);
});

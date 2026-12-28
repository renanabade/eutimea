// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const user = { id: "writing-fallback-account" };
const io = vi.hoisted(() => ({ patch: vi.fn(), checkpoint: vi.fn(), ready: false }));
// The local replica and HTTP are the boundaries; the real hook decides which one saves.
vi.mock("../src/lib/api", () => ({ api: { patch: io.patch, get: vi.fn(), post: vi.fn(), del: vi.fn() } }));
vi.mock("../src/lib/auth", () => ({ useAuth: () => ({ data: user }) }));
vi.mock("../src/features/writing/local/runtime", () => {
  const states = [false, true].map((ready) => ({
    ready,
    pending: 0,
    blocked: 0,
    syncing: false,
    online: true,
    revision: 0,
    error: ready ? null : "local_storage_unsupported",
  }));
  const runtime = {
    user,
    subscribe: () => () => {},
    snapshot: () => states[io.ready ? 1 : 0],
    start: async () => {},
    createContentEditor: () => ({ checkpoint: io.checkpoint, flush: async () => {}, release: () => {} }),
  };
  return { writingRuntime: () => runtime };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { useNoteContentCheckpoint } = await import("../src/lib/writing");

const page = {
  id: "page-1",
  user_id: user.id,
  parent_id: null,
  kind: "page",
  title: "Título sintético",
  body: "",
  position: 0,
  updated_at: "2026-10-01T00:00:00Z",
};
let root: Root | undefined, api: ReturnType<typeof useNoteContentCheckpoint>;
function Probe() {
  api = useNoteContentCheckpoint(page.id);
  return null;
}
async function mount() {
  const host = document.createElement("div");
  root = createRoot(host);
  const client = new QueryClient();
  client.setQueryData(["auth", "me"], user);
  await act(async () => root!.render(createElement(QueryClientProvider, { client }, createElement(Probe))));
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.clearAllMocks();
  vi.useRealTimers();
  io.ready = false;
});

describe("Notebook without a ready local replica", () => {
  it("saves the latest content via PATCH with debounce, without going through the replica", async () => {
    vi.useFakeTimers();
    io.patch.mockImplementation(async (_path: string, data: { body: string }) => ({ page: { ...page, ...data } }));
    await mount();
    const first = api.checkpoint({ title: page.title, body: "Corpo" });
    const last = api.checkpoint({ title: page.title, body: "Corpo sintético" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    await expect(first).resolves.toMatchObject({ body: "Corpo sintético" });
    await expect(last).resolves.toMatchObject({ body: "Corpo sintético" });
    expect(io.patch).toHaveBeenCalledTimes(1);
    expect(io.patch).toHaveBeenCalledWith(
      "/writing/page-1",
      { title: page.title, body: "Corpo sintético" },
      { keepalive: true },
    );
    expect(io.checkpoint).not.toHaveBeenCalled();
  });

  it("unmounting with a pending edit sends the PATCH immediately", async () => {
    vi.useFakeTimers();
    io.patch.mockResolvedValue({ page });
    await mount();
    void api.checkpoint({ title: page.title, body: "Antes de sair" });
    await act(async () => root!.unmount());
    root = undefined;
    expect(io.patch).toHaveBeenCalledWith(
      "/writing/page-1",
      { title: page.title, body: "Antes de sair" },
      { keepalive: true },
    );
  });

  it("with the replica ready, the content goes to the local checkpoint", async () => {
    io.ready = true;
    io.checkpoint.mockResolvedValue({ ...page, body: "Local" });
    await mount();
    await expect(api.checkpoint({ title: page.title, body: "Local" })).resolves.toMatchObject({ body: "Local" });
    expect(io.patch).not.toHaveBeenCalled();
  });
});

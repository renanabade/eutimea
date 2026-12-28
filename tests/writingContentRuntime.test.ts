import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { User, NotePage } from "../shared/types";
import { WritingRuntime } from "../src/features/writing/local/runtime";
import { openWritingLocal } from "../src/features/writing/local/store";
vi.mock("../src/features/writing/local/store", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openWritingLocal: vi.fn(),
}));
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const page = { id: "page", title: "old", body: "old" } as NotePage;
let runtime: WritingRuntime;
beforeEach(() => {
  vi.stubGlobal("navigator", { onLine: false });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal("localStorage", { getItem: () => "device" });
});
afterEach(async () => {
  await runtime?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function setup(
  checkpointContent: (id: string, data: { title: string; body: string }, tail?: string) => Promise<unknown>,
) {
  vi.mocked(openWritingLocal).mockResolvedValue({
    rememberSession: async () => {},
    status: async () => ({ ready: true, pending: 1, blocked: 0 }),
    checkpointContent,
    close: async () => {},
    sync: async () => {},
  } as never);
  runtime = new WritingRuntime({ id: "A" } as User);
  await runtime.start();
  return runtime.createContentEditor("page");
}
it("starts the checkpoint without 700ms, confirms after commit, keeps only the newest following snapshot", async () => {
  const gate = deferred(),
    entered = deferred();
  const committed: string[] = [];
  let first = true;
  const editor = await setup(async (_id, data) => {
    if (first) {
      first = false;
      entered.resolve();
      await gate.promise;
    }
    committed.push(data.body);
    return { operation_id: "own-tail", page: { ...page, ...data } };
  });
  let saved = false;
  const a = editor.checkpoint({ title: "a", body: "first" }).then(() => {
    saved = true;
  });
  await entered.promise;
  expect(saved).toBe(false);
  const b = editor.checkpoint({ title: "a", body: "middle" });
  const c = editor.checkpoint({ title: "a", body: "last" });
  gate.resolve();
  await Promise.all([a, b, c]);
  expect(committed).toEqual(["first", "last"]);
  expect((await c).body).toBe("last");
  editor.release();
});
it("debounce controls only the send; blur/background/exit drain the same work without duplicating", async () => {
  vi.useFakeTimers();
  const committed: string[] = [];
  let requests = 0;
  const editor = await setup(async (_id, data) => {
    committed.push(data.body);
    return { operation_id: "own-tail", page: { ...page, ...data } };
  });
  runtime.synchronize = async () => {
    requests++;
  };
  await editor.checkpoint({ title: "a", body: "local" });
  expect(committed).toEqual(["local"]);
  expect(requests).toBe(0);
  await vi.advanceTimersByTimeAsync(699);
  expect(requests).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests).toBe(1);
  await editor.flush();
  await editor.flush();
  editor.release();
  expect(committed).toEqual(["local"]);
  expect(requests).toBe(1);
});
it("close during a write does not confirm the revision or start a snapshot/sender of the old session", async () => {
  const gate = deferred(),
    entered = deferred();
  const committed: string[] = [];
  let requests = 0;
  const editor = await setup(async (_id, data) => {
    entered.resolve();
    await gate.promise;
    committed.push(data.body);
    return { operation_id: "own-tail", page: { ...page, ...data } };
  });
  runtime.synchronize = async () => {
    requests++;
  };
  const a = editor.checkpoint({ title: "A", body: "old account" });
  const rejectedA = expect(a).rejects.toThrow("closed");
  await entered.promise;
  const b = editor.checkpoint({ title: "A", body: "queued account" });
  const rejectedB = expect(b).rejects.toThrow("closed");
  await runtime.close();
  gate.resolve();
  await Promise.all([rejectedA, rejectedB]);
  expect(committed).toEqual(["old account"]);
  expect(requests).toBe(0);
});
it("a local failure rejects the confirmation and the next edit can still be written", async () => {
  let first = true;
  const editor = await setup(async (_id, data) => {
    if (first) {
      first = false;
      throw new Error("quota");
    }
    return { operation_id: "own-tail", page: { ...page, ...data } };
  });
  await expect(editor.checkpoint({ title: "A", body: "fail" })).rejects.toThrow("quota");
  expect((await editor.checkpoint({ title: "A", body: "retry" })).body).toBe("retry");
  editor.release();
});
it("an edit triggered by the previous receipt also starts a checkpoint without getting stuck", async () => {
  const committed: string[] = [];
  const editor = await setup(async (_id, data) => {
    committed.push(data.body);
    return { operation_id: "own-tail", page: { ...page, ...data } };
  });
  await editor
    .checkpoint({ title: "A", body: "first" })
    .then(() => editor.checkpoint({ title: "A", body: "following" }));
  expect(committed).toEqual(["first", "following"]);
  editor.release();
});

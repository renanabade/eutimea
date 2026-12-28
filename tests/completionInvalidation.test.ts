// @vitest-environment happy-dom
// Checking or unchecking changes the account streak and the friends' weekly scoreboard, both through the direct
// route and the device replica (R2-07, R2-08).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const unmounts: (() => void)[] = [];
/** The minimum of renderHook: mounts the hook and returns the last value. */
function renderHook<T>(hook: () => T, { wrapper }: { wrapper: (props: { children: unknown }) => unknown }) {
  const result = { current: undefined as T };
  const Probe = () => {
    result.current = hook();
    return null;
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(createElement(wrapper as never, null, createElement(Probe))));
  unmounts.push(() => act(() => root.unmount()));
  return { result };
}
async function waitFor(check: () => void) {
  for (let i = 0; ; i++) {
    try {
      check();
      return;
    } catch (error) {
      if (i > 50) throw error;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    }
  }
}

type Listener = () => void;
const rhythmReplica = (() => {
  const listeners = new Set<Listener>();
  let state = { pending: 0, syncing: false };
  return {
    snapshot: () => state,
    subscribe: (fn: Listener) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set(next: typeof state) {
      state = next;
      listeners.forEach((fn) => fn());
    },
  };
})();
const local = { rhythm: false };

vi.mock("@/lib/api", () => ({ api: { post: vi.fn(async (_path: string, body: unknown) => body), get: vi.fn() } }));
const none = { runtime: null };
vi.mock("@/lib/tasks", async (orig) => ({
  ...(await orig<object>()),
  useTaskConnection: () => none,
  writeTaskIfLocal: async () => false,
}));
vi.mock("@/lib/lists", async (orig) => ({
  ...(await orig<object>()),
  useListConnection: () => none,
  writeListIfLocal: async () => false,
}));
vi.mock("@/lib/shopping", async (orig) => ({
  ...(await orig<object>()),
  useShoppingConnection: () => none,
  writeShoppingIfLocal: async () => false,
}));
vi.mock("@/lib/reading", async (orig) => ({
  ...(await orig<object>()),
  useReadingConnection: () => none,
  writeReadingIfLocal: async () => false,
}));
vi.mock("@/lib/cycle", async (orig) => ({
  ...(await orig<object>()),
  useCycleConnection: () => none,
  writeCycleIfLocal: async () => false,
}));
vi.mock("@/lib/workout", async (orig) => ({
  ...(await orig<object>()),
  useWorkoutConnection: () => none,
  writeWorkoutIfLocal: async () => false,
}));
vi.mock("@/lib/academic", async (orig) => ({
  ...(await orig<object>()),
  useAcademicConnection: () => none,
  writeAcademicIfLocal: async () => false,
}));
vi.mock("@/lib/rhythm", async (orig) => ({
  ...(await orig<object>()),
  useRhythmConnection: () => ({ runtime: rhythmReplica }),
  writeRhythmIfLocal: async () => local.rhythm,
}));

const { useToggleCompletion, ACCOUNT_STREAK_KEY } = await import("@/lib/completion");
const { FRIENDS_KEY } = await import("@/lib/friends");

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(ACCOUNT_STREAK_KEY, { week_xp: 0 });
  qc.setQueryData(FRIENDS_KEY, { friends: [] });
  const wrapper = ({ children }: { children: unknown }) =>
    createElement(QueryClientProvider, { client: qc }, children as never);
  const { result } = renderHook(() => useToggleCompletion("week-2026-12-07"), { wrapper });
  const stale = () => [
    qc.getQueryState(ACCOUNT_STREAK_KEY)?.isInvalidated,
    qc.getQueryState(FRIENDS_KEY)?.isInvalidated,
  ];
  const reset = () => {
    qc.setQueryData(ACCOUNT_STREAK_KEY, { week_xp: 0 });
    qc.setQueryData(FRIENDS_KEY, { friends: [] });
  };
  return { result, stale, reset };
}
const key = "11111111-1111-4111-8111-111111111111|week-2026-12-07-dow-4|22222222-2222-4222-8222-222222222222";

afterEach(() => {
  unmounts.splice(0).forEach((unmount) => unmount());
  local.rhythm = false;
  rhythmReplica.set({ pending: 0, syncing: false });
});

describe("checking invalidates the streak and friends' scoreboard", () => {
  it.each([true, false])("through the direct route (done=%s)", async (done) => {
    const { result, stale } = setup();
    await act(async () => {
      await result.current.mutateAsync({ source_key: key, done });
    });
    await waitFor(() => expect(stale()).toEqual([true, true]));
  });

  it.each([true, false])("through the Rhythm replica, again when the send finishes (done=%s)", async (done) => {
    local.rhythm = true;
    rhythmReplica.set({ pending: 1, syncing: true });
    const { result, stale, reset } = setup();
    await act(async () => {
      await result.current.mutateAsync({ source_key: key, done });
    });
    await waitFor(() => expect(stale()).toEqual([true, true]));
    reset();
    expect(stale()).toEqual([false, false]);
    act(() => rhythmReplica.set({ pending: 0, syncing: false }));
    expect(stale()).toEqual([true, true]);
  });
});

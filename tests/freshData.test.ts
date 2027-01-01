// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectFreshData,
  holdNotePull,
  isNotePullHeld,
  WAKE_COOLDOWN_MS,
  type FreshReplica,
} from "../src/lib/freshData";

// QA of 2.1.1: a card, a subject or a Notebook page created in one tab only showed in the other after a reload.
function replica(editing?: () => boolean) {
  const listeners = new Set<() => void>();
  let pending = 0;
  const synchronize = vi.fn(async () => {});
  return {
    synchronize,
    setPending: (value: number) => {
      pending = value;
      listeners.forEach((listener) => listener());
    },
    value: {
      snapshot: () => ({ ready: true, pending }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      synchronize,
      editing,
    } satisfies FreshReplica,
  };
}
const stops: (() => void)[] = [];
function tab(replicas: FreshReplica[], onOtherTab = vi.fn()) {
  let announce = () => {};
  stops.push(
    connectFreshData({
      channelName: "eut:fresh:test",
      replicas,
      onConfirmedWrite: (fn) => {
        announce = fn;
        return () => {};
      },
      onOtherTab,
    }),
  );
  return { onOtherTab, confirmWrite: () => announce() };
}
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
});

describe("fresh data between tabs and devices", () => {
  it("tells the other tab when a local queue reaches the server, not while it waits", async () => {
    const local = replica();
    const a = tab([local.value]);
    const b = tab([]);
    local.setPending(1);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(b.onOtherTab).not.toHaveBeenCalled();
    local.setPending(0);
    await vi.waitFor(() => expect(b.onOtherTab).toHaveBeenCalledTimes(1));
    expect(a.onOtherTab).not.toHaveBeenCalled();
  });

  it("tells the other tab about a write confirmed over HTTP", async () => {
    const a = tab([]);
    const b = tab([]);
    a.confirmWrite();
    await vi.waitFor(() => expect(b.onOtherTab).toHaveBeenCalledTimes(1));
  });

  it("pulls on return at most once per window, and never under an open editor", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const plain = replica();
    const note = replica(isNotePullHeld);
    tab([plain.value, note.value]);
    const release = holdNotePull();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(plain.synchronize).toHaveBeenCalledTimes(1);
    expect(note.synchronize).not.toHaveBeenCalled();
    release();
    now.mockReturnValue(1_000_000 + WAKE_COOLDOWN_MS);
    window.dispatchEvent(new Event("focus"));
    expect(plain.synchronize).toHaveBeenCalledTimes(2);
    expect(note.synchronize).toHaveBeenCalledTimes(1);
  });
});

// Free Finance preview (#90 A7): the offline replica follows the window the server delivers. When the plan or the
// preview month changes, the old cursor does not cover what entered or left the window; the replica is rebuilt by
// snapshot, without losing the queue.
import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { openFinanceLocal } from "../src/features/finance/local/store";
import type { FinanceSyncTransport } from "../src/features/finance/local/transport";

if (!(globalThis.navigator as { locks?: unknown }).locks) {
  const tails = new Map<string, Promise<unknown>>();
  Object.defineProperty(globalThis.navigator, "locks", {
    configurable: true,
    value: {
      request: <T>(name: string, fn: () => Promise<T>) => {
        const run = (tails.get(name) ?? Promise.resolve()).then(fn, fn);
        tails.set(
          name,
          run.catch(() => undefined),
        );
        return run;
      },
    },
  });
}

it("rebuilds the replica by snapshot when the scope changes, and only then", async () => {
  const userId = crypto.randomUUID();
  let scope: string | undefined = "month:2026-11";
  const calls = { pull: 0, snapshot: 0 };
  const transport: FinanceSyncTransport = {
    authenticate: async () => userId,
    initialize: async () => {},
    pull: async () => {
      calls.pull++;
      return { documents: [], after: 5, until: 5, has_more: false, caught_up: true, scope };
    },
    push: async () => {
      throw new Error("no push expected");
    },
    snapshot: async () => {
      calls.snapshot++;
      return { documents: [], after: 5, until: 5, has_more: false, revision: 0, receipts: [], scope };
    },
  };
  const store = await openFinanceLocal({ userId, deviceId: crypto.randomUUID(), transport });
  try {
    // New replica ("full" by default) receiving the preview: snapshot of the month window.
    await store.sync();
    expect(calls.snapshot).toBe(1);
    expect(await store.status()).toMatchObject({ ready: true, scope: "month:2026-11" });
    // Same scope: only the incremental pull.
    await store.sync();
    expect(calls.snapshot).toBe(1);
    // Preview month rollover and, later, the subscription: each change rebuilds the replica once.
    scope = "month:2026-12";
    await store.sync();
    expect(calls.snapshot).toBe(2);
    expect(await store.status()).toMatchObject({ scope: "month:2026-12" });
    scope = undefined;
    await store.sync(); // old server/Premium without the field = "full"
    expect(calls.snapshot).toBe(3);
    expect(await store.status()).toMatchObject({ scope: "full" });
    await store.sync();
    expect(calls.snapshot).toBe(3);
  } finally {
    await store.close();
  }
});

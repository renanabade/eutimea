import { expect, it } from "vitest";
import { scheduleReplicaRefresh, type ReplicaRefresh } from "../src/lib/replicaRefresh";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("volta antes da puxada e puxa de novo se uma já estava no ar", async () => {
  const first = deferred();
  const calls: string[] = [];
  const replica: ReplicaRefresh = {
    snapshot: () => ({ syncing: calls.length === 0 }),
    synchronize: () => {
      calls.push("sync");
      return calls.length === 1 ? first.promise : Promise.resolve();
    },
  };

  scheduleReplicaRefresh(replica);
  expect(calls).toEqual(["sync"]);

  first.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(calls).toEqual(["sync", "sync"]);
});

it("puxa uma vez quando nada está sincronizando", async () => {
  const calls: string[] = [];
  const replica: ReplicaRefresh = {
    snapshot: () => ({ syncing: false }),
    synchronize: () => {
      calls.push("sync");
      return Promise.resolve();
    },
  };

  scheduleReplicaRefresh(replica);
  await Promise.resolve();
  await Promise.resolve();
  expect(calls).toEqual(["sync"]);
});

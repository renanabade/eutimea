// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { User } from "../shared/types";
import {
  persistQueryCache,
  restoreQueryCache,
  queryCacheNamespace,
  QUERY_CACHE_DEVICE,
} from "../src/lib/queryPersistence";

const secret = "Consulta com a terapeuta sintética";
const user = (id: string) => ({ id }) as User;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function rawRows(namespace: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(namespace);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result,
        request = db.transaction("state").objectStore("state").getAll();
      request.onsuccess = () => {
        resolve(request.result);
        db.close();
      };
      request.onerror = () => reject(request.error);
    };
  });
}

it("the query cache stays encrypted on the device, only reopens for the same account and leaves out what is not allowed", async () => {
  const owner = user(crypto.randomUUID()),
    other = user(crypto.randomUUID());
  const source = new QueryClient();
  source.setQueryData(["auth", "me"], owner);
  const stop = persistQueryCache(source, () => source.getQueryData<User>(["auth", "me"]));
  source.setQueryData(["invite-link", "s1"], { url: "https://convite.sintetico" });
  source.setQueryData(["sources"], { sources: [{ id: "s1", title: secret }] });
  await wait(1300);
  stop();

  const rows = await rawRows(await queryCacheNamespace(owner.id, localStorage.getItem(QUERY_CACHE_DEVICE)!));
  expect(rows).toHaveLength(1);
  const raw = new Uint8Array((rows[0] as { body: ArrayBuffer }).body);
  expect(new TextDecoder().decode(raw)).not.toContain("terapeuta");

  const reopened = new QueryClient();
  await restoreQueryCache(reopened, owner);
  expect(reopened.getQueryData(["sources"])).toEqual({ sources: [{ id: "s1", title: secret }] });
  expect(reopened.getQueryData(["invite-link", "s1"])).toBeUndefined();
  expect(
    reopened.getQueryState(["sources"])?.isInvalidated ||
      reopened.getQueryState(["sources"])!.dataUpdatedAt < Date.now(),
  ).toBe(true);

  const stranger = new QueryClient();
  await restoreQueryCache(stranger, other);
  expect(stranger.getQueryData(["sources"])).toBeUndefined();
});

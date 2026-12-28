// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { openAcademicLocal } from "../src/features/academic/local/store";
import { openAgendaLocal } from "../src/features/agenda/local/store";
import { openCycleLocal } from "../src/features/cycle/local/store";
import { openListLocal } from "../src/features/list/local/store";
import { openNoteLocal } from "../src/features/note/local/store";
import { openOrganizationLocal } from "../src/features/organization/local/store";
import { openReadingLocal } from "../src/features/reading/local/store";
import { openRhythmLocal } from "../src/features/rhythm/local/store";
import { openShoppingLocal } from "../src/features/shopping/local/store";
import { openWorkoutLocal } from "../src/features/workout/local/store";
import { openWritingLocal } from "../src/features/writing/local/store";
import { openLibraryStore, type LibraryTransport } from "../src/features/reading/libraryStore";
import { LOCAL_REPLICAS, purgeLocalReplicas } from "../src/features/local/purge";
import { QUERY_CACHE_DEVICE, openQueryCacheStore } from "../src/lib/queryPersistence";

type Opener = (options: { userId: string; deviceId: string }) => Promise<{ close(): Promise<void> | void }>;
const idle: LibraryTransport = {
  authenticate: async () => "",
  read: async () => {
    throw new Error("offline");
  },
  push: async () => {
    throw new Error("offline");
  },
};
const openers: Record<string, Opener> = {
  "eut.academic.device": openAcademicLocal,
  "eut.agenda.device": openAgendaLocal,
  "eut.cycle.device": openCycleLocal,
  "eut.list.device": openListLocal,
  "eut.note.device": openNoteLocal,
  "eut.organization.device": openOrganizationLocal,
  "eut.reading.device": openReadingLocal,
  "eut.rhythm.device": openRhythmLocal,
  "eut.shopping.device": openShoppingLocal,
  "eut.workout.device": openWorkoutLocal,
  "eut.writing.device": openWritingLocal,
  "eut.reading.library.device": (options) => openLibraryStore({ ...options, transport: idle }),
  [QUERY_CACHE_DEVICE]: openQueryCacheStore,
};

async function databases() {
  return new Set((await indexedDB.databases()).map((db) => db.name));
}

it("account deletion wipes from the device all the account's replicas and keys, and only its own", async () => {
  const deleted = crypto.randomUUID(),
    other = crypto.randomUUID();
  expect(Object.keys(openers).sort()).toEqual(LOCAL_REPLICAS.map((replica) => replica.device).sort());
  const namespaces = new Map<string, { mine: string; theirs: string }>();
  for (const replica of LOCAL_REPLICAS) {
    const deviceId = crypto.randomUUID();
    localStorage.setItem(replica.device, deviceId);
    for (const userId of [deleted, other]) await (await openers[replica.device]({ userId, deviceId })).close();
    namespaces.set(replica.device, {
      mine: await replica.namespace(deleted, deviceId),
      theirs: await replica.namespace(other, deviceId),
    });
  }
  const before = await databases();
  for (const { mine, theirs } of namespaces.values()) {
    expect(before.has(mine)).toBe(true);
    expect(before.has(theirs)).toBe(true);
  }

  await purgeLocalReplicas(deleted);

  const after = await databases();
  for (const replica of LOCAL_REPLICAS) {
    const { mine, theirs } = namespaces.get(replica.device)!;
    expect(after.has(mine), `réplica ${replica.device} sobrou`).toBe(false);
    expect(after.has(theirs), `réplica de outra conta em ${replica.device} sumiu`).toBe(true);
    const keys = await new Promise<string[]>((resolve, reject) => {
      const open = indexedDB.open(replica.keyDb);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result,
          request = db.transaction("keys").objectStore("keys").getAllKeys();
        request.onsuccess = () => {
          resolve(request.result as string[]);
          db.close();
        };
        request.onerror = () => reject(request.error);
      };
    });
    expect(keys, `chave de ${replica.device} sobrou`).not.toContain(mine);
    expect(keys, `chave de outra conta em ${replica.device} sumiu`).toContain(theirs);
  }
});

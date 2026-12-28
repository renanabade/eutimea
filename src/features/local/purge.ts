// Deletes an account's local replicas and keys from the device. Used on account DELETION: the data no longer exists
// on the server, so nothing here may survive in the browser. Logout does NOT call this, because deleting the local
// queue would lose offline writes not yet synced.
//
// Each tool keeps its own device id in localStorage; without it, that replica was never opened in this browser and
// there is nothing to delete. Tasks and Finance have their own cleanup.
import { Dexie } from "dexie";
import { academicLocalNamespace } from "@/features/academic/local/vault";
import { agendaLocalNamespace } from "@/features/agenda/local/vault";
import { cycleLocalNamespace } from "@/features/cycle/local/vault";
import { listLocalNamespace } from "@/features/list/local/vault";
import { noteLocalNamespace } from "@/features/note/local/vault";
import { organizationLocalNamespace } from "@/features/organization/local/vault";
import { readingLocalNamespace } from "@/features/reading/local/vault";
import { rhythmLocalNamespace } from "@/features/rhythm/local/vault";
import { shoppingLocalNamespace } from "@/features/shopping/local/vault";
import { workoutLocalNamespace } from "@/features/workout/local/vault";
import { writingLocalNamespace } from "@/features/writing/local/vault";
import { closeAcademicRuntimes } from "@/features/academic/local/runtime";
import { closeAgendaRuntimes } from "@/features/agenda/local/runtime";
import { closeCycleRuntimes } from "@/features/cycle/local/runtime";
import { closeListRuntimes } from "@/features/list/local/runtime";
import { closeNoteRuntimes } from "@/features/note/local/runtime";
import { closeOrganizationRuntimes } from "@/features/organization/local/runtime";
import { closeReadingRuntimes } from "@/features/reading/local/runtime";
import { closeRhythmRuntimes } from "@/features/rhythm/local/runtime";
import { closeShoppingRuntimes } from "@/features/shopping/local/runtime";
import { closeWorkoutRuntimes } from "@/features/workout/local/runtime";
import { closeWritingRuntimes } from "@/features/writing/local/runtime";
import { closeLibraryRuntimes } from "@/features/reading/libraryHooks";
import { QUERY_CACHE_DEVICE, QUERY_CACHE_KEY_DB, queryCacheNamespace } from "@/lib/queryPersistence";
import { clearLocalTodayPriorities } from "@/lib/todayPriorities";

interface Replica {
  device: string;
  keyDb: string;
  session?: string;
  namespace(userId: string, deviceId: string): Promise<string>;
}

export const LOCAL_REPLICAS: readonly Replica[] = [
  {
    device: "eut.academic.device",
    keyDb: "eutimea-academic-keys-v1",
    session: "eut.academic.session",
    namespace: academicLocalNamespace,
  },
  {
    device: "eut.agenda.device",
    keyDb: "eutimea-agenda-keys-v1",
    session: "eut.agenda.session",
    namespace: agendaLocalNamespace,
  },
  {
    device: "eut.cycle.device",
    keyDb: "eutimea-cycle-keys-v1",
    session: "eut.cycle.session",
    namespace: cycleLocalNamespace,
  },
  {
    device: "eut.list.device",
    keyDb: "eutimea-local-keys-v1",
    session: "eut.list.session",
    namespace: listLocalNamespace,
  },
  {
    device: "eut.note.device",
    keyDb: "eutimea-note-keys-v1",
    session: "eut.note.session",
    namespace: noteLocalNamespace,
  },
  { device: "eut.organization.device", keyDb: "eutimea-organization-keys-v1", namespace: organizationLocalNamespace },
  {
    device: "eut.reading.device",
    keyDb: "eutimea-reading-keys-v1",
    session: "eut.reading.session",
    namespace: readingLocalNamespace,
  },
  {
    device: "eut.reading.library.device",
    keyDb: "eutimea-reading-keys-v1",
    namespace: async (userId, deviceId) =>
      (await readingLocalNamespace(userId, deviceId)).replace("reading-v1", "reading-library-v1"),
  },
  {
    device: "eut.rhythm.device",
    keyDb: "eutimea-rhythm-keys-v1",
    session: "eut.rhythm.session",
    namespace: rhythmLocalNamespace,
  },
  {
    device: "eut.shopping.device",
    keyDb: "eutimea-shopping-keys-v1",
    session: "eut.shopping.session",
    namespace: shoppingLocalNamespace,
  },
  {
    device: "eut.workout.device",
    keyDb: "eutimea-workout-keys-v1",
    session: "eut.workout.session",
    namespace: workoutLocalNamespace,
  },
  { device: "eut.writing.device", keyDb: "eutimea-writing-keys-v1", namespace: writingLocalNamespace },
  { device: QUERY_CACHE_DEVICE, keyDb: QUERY_CACHE_KEY_DB, namespace: queryCacheNamespace },
];

async function deleteKey(keyDb: string, namespace: string) {
  const db = new Dexie(keyDb);
  db.version(1).stores({ keys: "id" });
  try {
    await db.open();
    await db.table("keys").delete(namespace);
  } finally {
    db.close();
  }
}

/**
 * Deletes all of the account's replicas on this device. One failure does not stop the others; the error is returned
 * at the end so the caller decides what to show.
 */
export async function purgeLocalReplicas(userId: string): Promise<void> {
  clearLocalTodayPriorities(userId);
  for (const close of [
    closeAcademicRuntimes,
    closeAgendaRuntimes,
    closeCycleRuntimes,
    closeListRuntimes,
    closeNoteRuntimes,
    closeOrganizationRuntimes,
    closeReadingRuntimes,
    closeRhythmRuntimes,
    closeShoppingRuntimes,
    closeWorkoutRuntimes,
    closeWritingRuntimes,
    closeLibraryRuntimes,
  ])
    close();
  const results = await Promise.allSettled(
    LOCAL_REPLICAS.map(async (replica) => {
      if (replica.session && localStorage.getItem(replica.session) === userId) localStorage.removeItem(replica.session);
      const deviceId = localStorage.getItem(replica.device);
      if (!deviceId) return;
      const namespace = await replica.namespace(userId, deviceId);
      await Dexie.delete(namespace);
      await deleteKey(replica.keyDb, namespace);
    }),
  );
  const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) throw failed.reason;
}

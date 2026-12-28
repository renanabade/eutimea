import { Dexie } from "dexie";
import { openTaskVault, deleteTaskVaultKey, type TaskEnvelope } from "@/features/tasks/local/vault";
import type { Moment } from "@shared/engines";
import type { LifeAreaId } from "./onboardingRecipes";
import type { DiscoveryStart } from "@/features/discovery/catalog";

export type OnboardingDraft = {
  cycle?: "monthly" | "annual";
  offerClosed?: boolean;
  showOffer?: boolean;
  rhythmChosen?: boolean;
  itemIds?: Record<string, string>;
  step: 1 | 2 | 3 | 4 | 5;
  areas: LifeAreaId[];
  routines: { key: string; name: string; area: LifeAreaId | null }[];
  routinesOn: boolean;
  drafts: { key: string; title: string; dow: number[]; moment: Moment | null }[];
  dump: string;
  jobState: Record<string, "pending" | "running" | "done" | "error">;
  opens: Record<string, DiscoveryStart>;
  categoryIds: [LifeAreaId, string][];
  rhythmId: string | null;
  taskSourceId: string | null;
  savedItems: string[];
  requestIds: Record<string, string>;
};

export const onboardingDraftKey = (userId: string) => `eut:onb:${userId}`;
export function hasOnboardingDraft(userId: string) {
  try {
    return localStorage.getItem(onboardingDraftKey(userId)) !== null;
  } catch {
    return false;
  }
}

/** Only a presence marker is stored in localStorage; personal drafts use the same encrypted
 * IndexedDB/key protection as the offline replicas. Writes are serialized, including clear(). */
export async function openOnboardingDraft(userId: string) {
  const namespace = `eutimea-onboarding-v1-${userId}`;
  const db = new Dexie(namespace);
  db.version(1).stores({ draft: "id" });
  db.version(2).stores({ draft: "id", actions: "id" });
  await db.open();
  const vault = await openTaskVault(namespace);
  const table = db.table<{ id: string; value: TaskEnvelope }, string>("draft");
  let queue = Promise.resolve();
  return {
    async read(): Promise<OnboardingDraft | null> {
      const row = await table.get("current");
      if (!row) return null;
      const state = await vault.decrypt<OnboardingDraft>(row.value, "draft", "current");
      // A killed tab cannot leave a job permanently "running".
      state.jobState = Object.fromEntries(
        Object.entries(state.jobState).map(([key, value]) => [key, value === "running" ? "error" : value]),
      );
      return state;
    },
    save(state: OnboardingDraft) {
      const snapshot = structuredClone(state);
      queue = queue
        .catch(() => {})
        .then(async () => {
          const value = await vault.encrypt(snapshot, "draft", "current");
          await table.put({ id: "current", value });
          localStorage.setItem(onboardingDraftKey(userId), "1");
        });
      return queue;
    },
    clear() {
      queue = queue
        .catch(() => {})
        .then(async () => {
          await table.clear();
          localStorage.removeItem(onboardingDraftKey(userId));
        });
      return queue;
    },
    close() {
      void queue.catch(() => {}).then(() => db.close());
    },
  };
}
export type OnboardingDraftStore = Awaited<ReturnType<typeof openOnboardingDraft>>;

export async function deleteOnboardingDraft(userId: string) {
  const namespace = `eutimea-onboarding-v1-${userId}`;
  await Dexie.delete(namespace);
  await deleteTaskVaultKey(namespace);
  localStorage.removeItem(onboardingDraftKey(userId));
}

/** Separate encrypted rows for real-screen composers; never set the legacy wizard marker. */
export async function openActionDraft<T>(userId: string, id: string) {
  const namespace = `eutimea-onboarding-v1-${userId}`;
  const db = new Dexie(namespace);
  db.version(1).stores({ draft: "id" });
  db.version(2).stores({ draft: "id", actions: "id" });
  await db.open();
  const vault = await openTaskVault(namespace);
  const table = db.table<{ id: string; value: TaskEnvelope }, string>("actions");
  let queue = Promise.resolve();
  return {
    async read(): Promise<T | null> {
      const row = await table.get(id);
      return row ? vault.decrypt<T>(row.value, "actions", id) : null;
    },
    save(state: T) {
      const snapshot = structuredClone(state);
      queue = queue
        .catch(() => {})
        .then(async () => {
          await table.put({ id, value: await vault.encrypt(snapshot, "actions", id) });
        });
      return queue;
    },
    clear() {
      queue = queue.catch(() => {}).then(() => table.delete(id));
      return queue;
    },
    close() {
      void queue.catch(() => {}).then(() => db.close());
    },
  };
}

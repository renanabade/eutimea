import { Dexie } from "dexie";
import type { User } from "@shared/types";
import { financeDeviceId } from "@/features/finance/local/session";
import { openTaskLocal } from "./store";
import { deleteTaskVaultKey, taskLocalNamespace } from "./vault";
import { closeTaskRuntimes } from "./runtime";

const POINTER = "eut.tasks.session";

export async function restoreTaskSession(): Promise<User | null> {
  const userId = localStorage.getItem(POINTER);
  if (!userId || localStorage.getItem("eut:local-signed-out") === "1") return null;
  const owner = localStorage.getItem("eut.finance.owner");
  if (owner && owner !== userId) return null;
  const store = await openTaskLocal({ userId, deviceId: await financeDeviceId() });
  try {
    const status = await store.status(),
      user = await store.session();
    return status.ready && user?.id === userId ? user : null;
  } finally {
    await store.close();
  }
}

export async function deleteTaskSession(userId: string) {
  closeTaskRuntimes();
  if (localStorage.getItem(POINTER) === userId) localStorage.removeItem(POINTER);
  const namespace = await taskLocalNamespace(userId, await financeDeviceId());
  await Dexie.delete(namespace);
  await deleteTaskVaultKey(namespace);
}

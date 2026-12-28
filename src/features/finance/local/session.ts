import type { User } from "@shared/types";
import { openFinanceLocal, FinanceLocalError, type FinanceLocalStore } from "./store";
import { lockFinanceLocal, deleteFinanceLocal } from "./recovery";

const DEVICE = "eut.finance.device",
  POINTER = "eut.finance.session",
  OWNER = "eut.finance.owner";
export const LOCAL_SIGNED_OUT = "eut:local-signed-out";
export const FINANCE_SESSION_LOCKED = "eut:finance-session-locked";
export function isLocallySignedOut() {
  return localStorage.getItem(LOCAL_SIGNED_OUT) === "1";
}
export async function financeDeviceId(): Promise<string> {
  if (!navigator.locks) throw new FinanceLocalError("local_storage_unsupported");
  return navigator.locks.request("eut:finance-device", () => {
    const previous = localStorage.getItem(DEVICE);
    if (previous) return previous;
    const id = crypto.randomUUID();
    localStorage.setItem(DEVICE, id);
    return id;
  });
}
export function rememberedFinanceIdentity() {
  const userId = localStorage.getItem(POINTER),
    deviceId = localStorage.getItem(DEVICE);
  return userId && deviceId ? { userId, deviceId } : null;
}
export async function rememberFinanceSession(store: FinanceLocalStore, user: User) {
  const owner = localStorage.getItem(OWNER);
  if (isLocallySignedOut() || (owner && owner !== user.id)) return;
  await store.rememberSession(user);
  if (!isLocallySignedOut() && (!localStorage.getItem(OWNER) || localStorage.getItem(OWNER) === user.id)) {
    localStorage.setItem(POINTER, user.id);
  }
}
export async function restoreFinanceSession(): Promise<User | null> {
  const identity = rememberedFinanceIdentity();
  if (!identity || isLocallySignedOut()) return null;
  let store: FinanceLocalStore | undefined;
  try {
    store = await openFinanceLocal(identity);
    if (!(await store.status()).ready) return null;
    const user = (await store.session()) as User | null;
    const owner = localStorage.getItem(OWNER);
    return user?.id === identity.userId &&
      !isLocallySignedOut() &&
      localStorage.getItem(POINTER) === identity.userId &&
      (!owner || owner === identity.userId)
      ? user
      : null;
  } catch {
    return null;
  } finally {
    await store?.close();
  }
}
export async function lockFinanceSession() {
  // Persist the local sign-out first, including when a key or database is unreadable.
  localStorage.setItem(LOCAL_SIGNED_OUT, "1");
  window.dispatchEvent(new Event(FINANCE_SESSION_LOCKED));
  const identity = rememberedFinanceIdentity();
  if (identity) await lockFinanceLocal(identity);
}
export async function deleteFinanceSession(userId: string) {
  const current = localStorage.getItem(OWNER);
  if (!current || current === userId) {
    localStorage.setItem(LOCAL_SIGNED_OUT, "1");
    window.dispatchEvent(new Event(FINANCE_SESSION_LOCKED));
  }
  const deviceId = localStorage.getItem(DEVICE);
  if (deviceId) await deleteFinanceLocal({ userId, deviceId });
  if (localStorage.getItem(POINTER) === userId) localStorage.removeItem(POINTER);
  localStorage.removeItem(`eut.finance.book:${userId}`);
}
export async function acceptFinanceLogin(userId: string, explicit = true, isCurrent = () => true) {
  if (!isCurrent()) throw new FinanceLocalError("stale_session");
  if (!explicit && isLocallySignedOut()) throw new FinanceLocalError("locked");
  const identity = rememberedFinanceIdentity();
  if (identity && identity.userId !== userId) {
    window.dispatchEvent(new Event(FINANCE_SESSION_LOCKED));
    await lockFinanceLocal(identity);
    if (!isCurrent()) throw new FinanceLocalError("stale_session");
    localStorage.removeItem(POINTER);
  }
  localStorage.setItem(OWNER, userId);
  if (explicit) localStorage.removeItem(LOCAL_SIGNED_OUT);
  else if (isLocallySignedOut()) throw new FinanceLocalError("locked");
}
export function assertFinanceSession(userId: string) {
  const owner = localStorage.getItem(OWNER);
  if (isLocallySignedOut() || (owner && owner !== userId)) throw new FinanceLocalError("locked");
}

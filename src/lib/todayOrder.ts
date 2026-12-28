import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "./auth";

const PREFIX = "eut:today_order:";
const EMPTY: readonly string[] = [];
const listeners = new Set<() => void>();
const cache = new Map<string, readonly string[]>();

function emit() {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function read(uid: string): readonly string[] {
  const cached = cache.get(uid);
  if (cached) return cached;
  let value: readonly string[] = EMPTY;
  try {
    const parsed = JSON.parse(localStorage.getItem(`${PREFIX}${uid}`) ?? "[]") as unknown;
    if (Array.isArray(parsed)) value = [...new Set(parsed.filter((item): item is string => typeof item === "string"))];
  } catch {
    /* the default order stays available without localStorage */
  }
  cache.set(uid, value);
  return value;
}

function write(uid: string, order: readonly string[]) {
  const next = [...order];
  cache.set(uid, next);
  try {
    localStorage.setItem(`${PREFIX}${uid}`, JSON.stringify(next));
  } catch {
    /* keeps it in the session */
  }
  emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (!event.key?.startsWith(PREFIX)) return;
    cache.delete(event.key.slice(PREFIX.length));
    emit();
  });
}

export function moveTodayEntry(ids: readonly string[], sourceId: string, targetId: string): string[] {
  const from = ids.indexOf(sourceId);
  const target = ids.indexOf(targetId);
  if (from < 0 || target < 0 || from === target) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved!);
  return next;
}

export function arrangeTodayEntries<T extends { id: string; position: number }>(
  entries: readonly T[],
  pinned: ReadonlySet<string>,
  manualOrder: readonly string[],
): T[] {
  const rank = new Map(manualOrder.map((id, index) => [id, index]));
  const ordered = [...entries].sort((a, b) => {
    const ar = rank.get(a.id);
    const br = rank.get(b.id);
    if (ar !== undefined || br !== undefined) return (ar ?? Number.MAX_SAFE_INTEGER) - (br ?? Number.MAX_SAFE_INTEGER);
    return a.position - b.position;
  });
  return [...ordered.filter((entry) => pinned.has(entry.id)), ...ordered.filter((entry) => !pinned.has(entry.id))];
}

export function useTodayOrder() {
  const { data: user } = useAuth();
  const uid = user?.id ?? "anon";
  const order = useSyncExternalStore(
    subscribe,
    () => read(uid),
    () => EMPTY,
  );
  const reorder = useCallback(
    (visibleIds: readonly string[], sourceId: string, targetId: string) => {
      const moved = moveTodayEntry(visibleIds, sourceId, targetId);
      const hidden = read(uid).filter((id) => !visibleIds.includes(id));
      write(uid, [...moved, ...hidden]);
    },
    [uid],
  );
  return { order, reorder };
}

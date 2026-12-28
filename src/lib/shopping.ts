import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { shoppingRuntime, type ShoppingConnection } from "@/features/shopping/local/runtime";
import type { ShoppingLocalChange } from "@/features/shopping/local/store";
import { ownsSource } from "./localSource";
const empty: ShoppingConnection = {
    ready: false,
    pending: 0,
    blocked: 0,
    syncing: false,
    online: false,
    revision: 0,
    error: null,
  },
  emptySnapshot = () => empty,
  emptySubscribe = () => () => {};
export function useShoppingConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? shoppingRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
function localShoppingQuery<T>(
  runtime: ReturnType<typeof shoppingRuntime> | null,
  state: ShoppingConnection,
  userId: string | undefined,
  key: readonly unknown[],
  queryFn: () => Promise<T>,
) {
  void userId;
  return {
    queryKey: ["shopping-local", ...key.slice(1)],
    enabled: !!runtime && state.ready,
    networkMode: "always" as const,
    retry: false,
    queryFn,
  };
}
export function useLocalShoppingSources() {
  const { runtime, state, userId } = useShoppingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["shopping-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localShoppingQuery(runtime, state, userId, ["shopping-local", userId, "sources"], () =>
      runtime!.store().then((store) => store.sources()),
    ),
  );
}
export function useLocalShoppingDoneKeys(prefix = "") {
  const { runtime, state, userId } = useShoppingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["shopping-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localShoppingQuery(runtime, state, userId, ["shopping-local", userId, "done", prefix], () =>
      runtime!.store().then((store) => store.doneKeys(prefix)),
    ),
  );
}
export function useLocalShoppingAuthors(prefix = "") {
  const { runtime, state, userId } = useShoppingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["shopping-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localShoppingQuery(runtime, state, userId, ["shopping-local", userId, "authors", prefix], () =>
      runtime!.store().then((store) => store.authors(prefix)),
    ),
  );
}
export async function writeShoppingIfLocal(
  runtime: ReturnType<typeof shoppingRuntime> | null,
  sourceId: string,
  change: ShoppingLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "shopping") return false;
  if (!runtime || !(await ownsSource(() => runtime.isShoppingSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

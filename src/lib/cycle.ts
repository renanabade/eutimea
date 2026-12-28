import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { cycleRuntime, type CycleConnection } from "@/features/cycle/local/runtime";
import type { CycleLocalChange } from "@/features/cycle/local/store";
import { ownsSource } from "./localSource";
const empty: CycleConnection = {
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
export function useCycleConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? cycleRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
function localCycleQuery<T>(
  runtime: ReturnType<typeof cycleRuntime> | null,
  state: CycleConnection,
  userId: string | undefined,
  key: readonly unknown[],
  queryFn: () => Promise<T>,
) {
  void userId;
  return {
    queryKey: ["cycle-local", ...key.slice(1)],
    enabled: !!runtime && state.ready,
    networkMode: "always" as const,
    retry: false,
    queryFn,
  };
}
export function useLocalCycleSources() {
  const { runtime, state, userId } = useCycleConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["cycle-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localCycleQuery(runtime, state, userId, ["cycle-local", userId, "sources"], () =>
      runtime!.store().then((store) => store.sources()),
    ),
  );
}
export function useLocalCycleDoneKeys(prefix = "") {
  const { runtime, state, userId } = useCycleConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["cycle-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localCycleQuery(runtime, state, userId, ["cycle-local", userId, "done", prefix], () =>
      runtime!.store().then((store) => store.doneKeys(prefix)),
    ),
  );
}
export function useLocalCycleAuthors(prefix = "") {
  const { runtime, state, userId } = useCycleConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["cycle-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localCycleQuery(runtime, state, userId, ["cycle-local", userId, "authors", prefix], () =>
      runtime!.store().then((store) => store.authors(prefix)),
    ),
  );
}
export async function writeCycleIfLocal(
  runtime: ReturnType<typeof cycleRuntime> | null,
  sourceId: string,
  change: CycleLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "cycle") return false;
  if (!runtime || !(await ownsSource(() => runtime.isCycleSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

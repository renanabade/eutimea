import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { rhythmRuntime, type RhythmConnection } from "@/features/rhythm/local/runtime";
import type { RhythmLocalChange } from "@/features/rhythm/local/store";
import { ownsSource } from "./localSource";
const empty: RhythmConnection = {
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
export function useRhythmConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? rhythmRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
function localRhythmQuery<T>(
  runtime: ReturnType<typeof rhythmRuntime> | null,
  state: RhythmConnection,
  userId: string | undefined,
  key: readonly unknown[],
  queryFn: () => Promise<T>,
) {
  void userId;
  return {
    queryKey: ["rhythm-local", ...key.slice(1)],
    enabled: !!runtime && state.ready,
    networkMode: "always" as const,
    retry: false,
    queryFn,
  };
}
export function useLocalRhythmSources() {
  const { runtime, state, userId } = useRhythmConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["rhythm-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localRhythmQuery(runtime, state, userId, ["rhythm-local", userId, "sources"], () =>
      runtime!.store().then((store) => store.sources()),
    ),
  );
}
export function useLocalRhythmDoneKeys(prefix = "") {
  const { runtime, state, userId } = useRhythmConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["rhythm-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localRhythmQuery(runtime, state, userId, ["rhythm-local", userId, "done", prefix], () =>
      runtime!.store().then((store) => store.doneKeys(prefix)),
    ),
  );
}
export function useLocalRhythmAuthors(prefix = "") {
  const { runtime, state, userId } = useRhythmConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["rhythm-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localRhythmQuery(runtime, state, userId, ["rhythm-local", userId, "authors", prefix], () =>
      runtime!.store().then((store) => store.authors(prefix)),
    ),
  );
}
export async function writeRhythmIfLocal(
  runtime: ReturnType<typeof rhythmRuntime> | null,
  sourceId: string,
  change: RhythmLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "rhythm") return false;
  if (!runtime || !(await ownsSource(() => runtime.isRhythmSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { readingRuntime, type ReadingConnection } from "@/features/reading/local/runtime";
import type { ReadingLocalChange } from "@/features/reading/local/store";
import { readingFlags } from "@/features/reading/local/model";
import type { ReadingTrackDocument } from "../../shared/reading/sync";
import { isoDayInTimeZone } from "./useToday";
import { ownsSource } from "./localSource";
const empty: ReadingConnection = {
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
export function useReadingConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? readingRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
function localReadingQuery<T>(
  runtime: ReturnType<typeof readingRuntime> | null,
  state: ReadingConnection,
  userId: string | undefined,
  key: readonly unknown[],
  queryFn: () => Promise<T>,
) {
  void userId;
  return {
    queryKey: ["reading-local", ...key.slice(1)],
    enabled: !!runtime && state.ready,
    networkMode: "always" as const,
    retry: false,
    queryFn,
  };
}
export function useLocalReadingSources() {
  const { runtime, state, userId } = useReadingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["reading-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localReadingQuery(runtime, state, userId, ["reading-local", userId, "sources"], () =>
      runtime!.store().then((store) => store.sources()),
    ),
  );
}
export function useLocalReadingDoneKeys(prefix = "") {
  const { runtime, state, userId } = useReadingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["reading-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localReadingQuery(runtime, state, userId, ["reading-local", userId, "done", prefix], () =>
      runtime!.store().then((store) => store.doneKeys(prefix)),
    ),
  );
}
export function useLocalReadingAuthors(prefix = "") {
  const { runtime, state, userId } = useReadingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["reading-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery(
    localReadingQuery(runtime, state, userId, ["reading-local", userId, "authors", prefix], () =>
      runtime!.store().then((store) => store.authors(prefix)),
    ),
  );
}
export function useLocalReadingFlags(sourceId: string) {
  const { runtime, state, userId } = useReadingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["reading-local", userId, "flags", sourceId] });
  }, [qc, userId, sourceId, state.revision]);
  return useQuery(
    localReadingQuery(runtime, state, userId, ["reading-local", userId, "flags", sourceId], () =>
      runtime!.store().then((store) => store.flags(sourceId)),
    ),
  );
}
export function useLocalReadingTracks(sourceId: string) {
  const { runtime, state, userId } = useReadingConnection(),
    { data: user } = useAuth(),
    localDate = isoDayInTimeZone(new Date(), user?.time_zone);
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["reading-local", userId, "tracks", sourceId] });
  }, [qc, userId, sourceId, state.revision]);
  return useQuery(
    localReadingQuery<Array<ReadingTrackDocument & { today: boolean; daily_entries: number }>>(
      runtime,
      state,
      userId,
      ["reading-local", userId, "tracks", sourceId, localDate],
      () => runtime!.store().then((store) => store.tracks(sourceId, localDate)),
    ),
  );
}
export async function writeReadingIfLocal(
  runtime: ReturnType<typeof readingRuntime> | null,
  sourceId: string,
  change: ReadingLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "reading_list") return false;
  if (!runtime || !(await ownsSource(() => runtime.isReadingSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}
export { readingFlags };

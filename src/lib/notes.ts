import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { noteRuntime, type NoteConnection } from "@/features/note/local/runtime";
import type { NoteLocalChange } from "@/features/note/local/store";
import { ownsSource } from "./localSource";
const empty: NoteConnection = {
  ready: false,
  pending: 0,
  blocked: 0,
  syncing: false,
  online: false,
  revision: 0,
  error: null,
};
const emptySnapshot = () => empty;
const emptySubscribe = () => () => {};
export function useNoteConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? noteRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
export function useLocalNoteSources() {
  const { runtime, state, userId } = useNoteConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["note-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["note-local", userId, "sources"],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.sources()),
  });
}
export async function writeNoteIfLocal(
  runtime: ReturnType<typeof noteRuntime> | null,
  sourceId: string,
  change: NoteLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "note") return false;
  if (!runtime || !(await ownsSource(() => runtime.isNoteSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

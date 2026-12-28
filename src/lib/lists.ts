import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { listRuntime, type ListConnection } from "@/features/list/local/runtime";
import type { ListLocalChange } from "@/features/list/local/store";
import { ownsSource } from "./localSource";

const empty: ListConnection = {
  ready: false,
  pending: 0,
  blocked: 0,
  syncing: false,
  online: false,
  revision: 0,
  error: null,
};
const emptySnapshot = () => empty,
  emptySubscribe = () => () => {};
export function useListConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? listRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
export function useLocalListSources() {
  const { runtime, state, userId } = useListConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["lists-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["lists-local", userId, "sources"],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.sources()),
  });
}
export function useLocalListDoneKeys(prefix: string) {
  const { runtime, state, userId } = useListConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["lists-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["lists-local", userId, "done", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.doneKeys(prefix)),
  });
}
export function useLocalListAuthors(prefix: string) {
  const { runtime, state, userId } = useListConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["lists-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["lists-local", userId, "authors", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.authors(prefix)),
  });
}
export async function writeListIfLocal(
  runtime: ReturnType<typeof listRuntime> | null,
  sourceId: string,
  change: ListLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "list") return false;
  if (!runtime || !(await ownsSource(() => runtime.isListSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

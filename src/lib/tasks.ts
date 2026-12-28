import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { taskRuntime, type TaskConnection } from "@/features/tasks/local/runtime";
import type { TaskLocalChange } from "@/features/tasks/local/store";
import { ownsSource } from "./localSource";

const empty: TaskConnection = {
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

export function useTaskConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? taskRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}

export function useLocalTaskSources() {
  const { runtime, state, userId } = useTaskConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["tasks-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["tasks-local", userId, "sources"],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.sources()),
  });
}

export function useLocalTaskDoneKeys(prefix: string) {
  const { runtime, state, userId } = useTaskConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["tasks-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["tasks-local", userId, "done", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.doneKeys(prefix)),
  });
}

export function useLocalTaskAuthors(prefix: string) {
  const { runtime, state, userId } = useTaskConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["tasks-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["tasks-local", userId, "authors", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.authors(prefix)),
  });
}

export function useLocalTaskMembers(sourceId: string, enabled: boolean) {
  const { runtime, state, userId } = useTaskConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["tasks-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["tasks-local", userId, "members", sourceId],
    enabled: enabled && !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.members(sourceId)),
  });
}

export async function writeTaskIfLocal(
  runtime: ReturnType<typeof taskRuntime> | null,
  sourceId: string,
  change: TaskLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "tasks") return false;
  if (!runtime || !(await ownsSource(() => runtime.isTaskSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

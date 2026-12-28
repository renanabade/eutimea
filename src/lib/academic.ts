import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { academicRuntime, type AcademicConnection } from "@/features/academic/local/runtime";
import type { AcademicLocalChange } from "@/features/academic/local/store";
import { ownsSource } from "./localSource";
const empty: AcademicConnection = {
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
export function useAcademicConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? academicRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}
export function useLocalAcademicSources() {
  const { runtime, state, userId } = useAcademicConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["academic-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["academic-local", userId, "sources"],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.sources()),
  });
}
export function useLocalAcademicDoneKeys(prefix = "") {
  const { runtime, state, userId } = useAcademicConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["academic-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["academic-local", userId, "done", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.doneKeys(prefix)),
  });
}
export function useLocalAcademicAuthors(prefix = "") {
  const { runtime, state, userId } = useAcademicConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["academic-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["academic-local", userId, "authors", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.authors(prefix)),
  });
}
export async function writeAcademicIfLocal(
  runtime: ReturnType<typeof academicRuntime> | null,
  sourceId: string,
  change: AcademicLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "planner" && knownType !== "timetable") return false;
  if (!runtime || !(await ownsSource(() => runtime.isAcademicSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { workoutRuntime, type WorkoutConnection } from "@/features/workout/local/runtime";
import type { WorkoutLocalChange } from "@/features/workout/local/store";
import { ownsSource } from "./localSource";

const empty: WorkoutConnection = {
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

export function useWorkoutConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? workoutRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}

export function useLocalWorkoutSources() {
  const { runtime, state, userId } = useWorkoutConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["workout-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["workout-local", userId, "sources"],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.sources()),
  });
}

export function useLocalWorkoutDoneKeys(prefix = "") {
  const { runtime, state, userId } = useWorkoutConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["workout-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["workout-local", userId, "done", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.doneKeys(prefix)),
  });
}

export function useLocalWorkoutAuthors(prefix = "") {
  const { runtime, state, userId } = useWorkoutConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["workout-local", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["workout-local", userId, "authors", prefix],
    enabled: !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.authors(prefix)),
  });
}

export function useLocalWorkoutFlags(sourceId: string) {
  const { runtime, state, userId } = useWorkoutConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["workout-local", userId, "flags", sourceId] });
  }, [qc, userId, sourceId, state.revision]);
  return useQuery({
    queryKey: ["workout-local", userId, "flags", sourceId],
    enabled: !!runtime && state.ready && !!sourceId,
    networkMode: "always",
    retry: false,
    queryFn: () => runtime!.store().then((store) => store.flags(sourceId)),
  });
}

export async function writeWorkoutIfLocal(
  runtime: ReturnType<typeof workoutRuntime> | null,
  sourceId: string,
  change: WorkoutLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "workout") return false;
  if (!runtime || !(await ownsSource(() => runtime.isWorkoutSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

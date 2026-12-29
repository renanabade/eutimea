import { firstActionWritten } from "./firstAction";
import { scheduleReplicaRefresh } from "./replicaRefresh";
import type { User } from "@shared/types";
// src/lib/sources.ts: the user's sources (with items): CRUD via TanStack Query.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { Source, SourceItem } from "@shared/types";
import type {
  AddItem,
  CreateSource,
  UpdateSource,
  UpdateItem,
  FromTemplate,
  SeedWorkout,
  PlannerConfigMutation,
  TimetableConfigMutation,
} from "@shared/schemas";
import { api } from "./api";
import { useLocalTaskSources, useTaskConnection, writeTaskIfLocal } from "./tasks";
import { useListConnection, useLocalListSources, writeListIfLocal } from "./lists";
import { useShoppingConnection, useLocalShoppingSources, writeShoppingIfLocal } from "./shopping";
import { useReadingConnection, useLocalReadingSources, writeReadingIfLocal } from "./reading";
import { useRhythmConnection, useLocalRhythmSources, writeRhythmIfLocal } from "./rhythm";
import { useCycleConnection, useLocalCycleSources, writeCycleIfLocal } from "./cycle";
import { useWorkoutConnection, useLocalWorkoutSources, writeWorkoutIfLocal } from "./workout";
import { useAcademicConnection, useLocalAcademicSources, writeAcademicIfLocal } from "./academic";
import { useNoteConnection, useLocalNoteSources, writeNoteIfLocal } from "./notes";
import { useAgendaConnection, writeAgendaIfLocal } from "./agenda";

export type SourceWithItems = Source & { items: SourceItem[] };

/** The 7 source identity colors, in the order the palette exposes them (`--cat-N` tokens). */
export const SOURCE_COLORS = [
  "var(--cat-1)",
  "var(--cat-2)",
  "var(--cat-3)",
  "var(--cat-4)",
  "var(--cat-5)",
  "var(--cat-6)",
  "var(--cat-7)",
] as const;

/**
 * The EFFECTIVE color of the source: the chosen one or, failing that, the default by position. It exists because a
 * source without `color` already shows colored on screen (the default by position): whoever DRAWS the choice needs
 * the same calculation, otherwise it shows seven options and none selected, hiding exactly the one in effect.
 */
export function sourceColor(s: { color: string | null; position: number }): string {
  return s.color || SOURCE_COLORS[s.position % SOURCE_COLORS.length]!;
}

type SourcesCache = { sources: SourceWithItems[] };

function updateSourcesCache(
  qc: ReturnType<typeof useQueryClient>,
  update: (sources: SourceWithItems[]) => SourceWithItems[],
): void {
  qc.setQueryData<SourcesCache>(["sources"], (old) => (old ? { sources: update(old.sources) } : old));
}

function replaceSource(qc: ReturnType<typeof useQueryClient>, source: SourceWithItems, preserveItems = false): void {
  updateSourcesCache(qc, (sources) =>
    sources.map((current) =>
      current.id === source.id
        ? { ...current, ...source, items: preserveItems ? current.items : source.items }
        : current,
    ),
  );
}

function cachedSourceType(qc: ReturnType<typeof useQueryClient>, sourceId: string): string | undefined {
  return qc.getQueryData<SourcesCache>(["sources"])?.sources.find((source) => source.id === sourceId)?.type;
}

export function useSources({ refetchOnMount = true }: { refetchOnMount?: boolean | "always" } = {}) {
  const local = useLocalTaskSources();
  const localList = useLocalListSources();
  const localShopping = useLocalShoppingSources();
  const localReading = useLocalReadingSources();
  const localRhythm = useLocalRhythmSources();
  const localCycle = useLocalCycleSources();
  const localWorkout = useLocalWorkoutSources();
  const localAcademic = useLocalAcademicSources();
  const localNote = useLocalNoteSources();
  const { runtime: agendaRuntime, state: agendaState, userId: agendaUserId } = useAgendaConnection();
  const qc = useQueryClient();
  const localAgenda = useQuery({
    queryKey: ["agenda-local", agendaUserId, "sources"],
    enabled: !!agendaRuntime && agendaState.ready,
    networkMode: "always",
    retry: false,
    queryFn: () => agendaRuntime!.store().then((store) => store.sources()),
  });
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["agenda-local", agendaUserId] });
  }, [qc, agendaUserId, agendaState.revision]);
  const remote = useQuery({
    queryKey: ["sources"],
    queryFn: () => api.get<{ sources: SourceWithItems[] }>("/sources"),
    select: (d) => d.sources,
    refetchOnMount,
    // 10s (not the default 30): it is the list the partner changes from the other side of the house. A new shopping
    // item must be there when I come back to the tab, not half a window later.
    staleTime: 10_000,
  });
  const nonTasks = (remote.data ?? []).filter(
    (source) =>
      ![
        "tasks",
        "list",
        "shopping",
        "reading_list",
        "rhythm",
        "cycle",
        "workout",
        "planner",
        "timetable",
        "note",
        "calendar",
      ].includes(source.type),
  );
  const localById = new Map((local.data ?? []).map((source) => [source.id, source]));
  const localListById = new Map((localList.data ?? []).map((source) => [source.id, source]));
  const localShoppingById = new Map((localShopping.data ?? []).map((source) => [source.id, source]));
  const localReadingById = new Map((localReading.data ?? []).map((source) => [source.id, source]));
  const localRhythmById = new Map((localRhythm.data ?? []).map((source) => [source.id, source]));
  const localWorkoutById = new Map((localWorkout.data ?? []).map((source) => [source.id, source]));
  const localAcademicById = new Map((localAcademic.data ?? []).map((source) => [source.id, source]));
  const localNoteById = new Map((localNote.data ?? []).map((source) => [source.id, source]));
  const localAgendaById = new Map((localAgenda.data ?? []).map((source) => [source.id, source]));
  // Without a remote response (API down), the local replica is the only available source and must keep opening
  // /tasks after an offline reload. When there is a response, however, the remote list is the authority on
  // existence/metadata: a deletion must not resurrect from the vault.
  const tasks =
    remote.data === undefined
      ? (local.data ?? [])
      : remote.data
          .filter((source) => source.type === "tasks")
          .map((source) => {
            const localSource = localById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const lists =
    remote.data === undefined
      ? (localList.data ?? [])
      : remote.data
          .filter((source) => source.type === "list")
          .map((source) => {
            const localSource = localListById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const shopping =
    remote.data === undefined
      ? (localShopping.data ?? [])
      : remote.data
          .filter((source) => source.type === "shopping")
          .map((source) => {
            const localSource = localShoppingById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const reading =
    remote.data === undefined
      ? (localReading.data ?? [])
      : remote.data
          .filter((source) => source.type === "reading_list")
          .map((source) => {
            const localSource = localReadingById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const rhythm =
    remote.data === undefined
      ? (localRhythm.data ?? [])
      : remote.data
          .filter((source) => source.type === "rhythm")
          .map((source) => {
            const localSource = localRhythmById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const cycles =
    remote.data === undefined
      ? (localCycle.data ?? [])
      : remote.data
          .filter((source) => source.type === "cycle")
          .map((source) => {
            const localSource = (localCycle.data ?? []).find((entry) => entry.id === source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const workouts =
    remote.data === undefined
      ? (localWorkout.data ?? [])
      : remote.data
          .filter((source) => source.type === "workout")
          .map((source) => {
            const localSource = localWorkoutById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const academics =
    remote.data === undefined
      ? (localAcademic.data ?? [])
      : remote.data
          .filter((source) => source.type === "planner" || source.type === "timetable")
          .map((source) => {
            const localSource = localAcademicById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const notes =
    remote.data === undefined
      ? (localNote.data ?? [])
      : remote.data
          .filter((source) => source.type === "note")
          .map((source) => {
            const localSource = localNoteById.get(source.id);
            return localSource ? { ...localSource, ...source, items: localSource.items } : source;
          });
  const calendars =
    remote.data === undefined
      ? (localAgenda.data ?? []).map((source) => ({ ...source, items: [] }))
      : remote.data
          .filter((source) => source.type === "calendar")
          .map((source) => {
            const localSource = localAgendaById.get(source.id);
            return localSource ? { ...source, ...localSource, items: source.items } : source;
          });
  const data = [
    ...nonTasks,
    ...tasks,
    ...lists,
    ...shopping,
    ...reading,
    ...rhythm,
    ...cycles,
    ...workouts,
    ...academics,
    ...notes,
    ...calendars,
  ].sort((a, b) => a.position - b.position);
  // An empty list is only an answer when something answered. With the remote fetch in progress and no local replica
  // open yet, empty means "loading": treating it as a new account made the blank Today (and onboarding, in a
  // browser without the mark) flash on every open. Offline the fetch is paused, not "fetching", and the local
  // replica keeps opening the app.
  const missing = remote.data === undefined && data.length === 0;
  const waiting = missing && remote.fetchStatus === "fetching";
  const isUnavailable = missing && (remote.failureCount > 0 || remote.fetchStatus === "paused");
  return {
    ...remote,
    data,
    isUnavailable,
    isLoading: waiting,
    isPending: waiting,
    status: waiting ? ("pending" as const) : ("success" as const),
  };
}

export function useCreateSource() {
  const qc = useQueryClient();
  const { runtime } = useTaskConnection();
  const { runtime: listRuntime } = useListConnection();
  const { runtime: shoppingRuntime } = useShoppingConnection();
  const { runtime: readingRuntime } = useReadingConnection();
  const { runtime: rhythmRuntime } = useRhythmConnection();
  const { runtime: cycleRuntime } = useCycleConnection();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  const { runtime: academicRuntime } = useAcademicConnection();
  const { runtime: noteRuntime } = useNoteConnection();
  const { runtime: agendaRuntime } = useAgendaConnection();
  return useMutation({
    mutationFn: (body: CreateSource) => api.post<{ source: SourceWithItems }>("/sources", body),
    onSuccess: ({ source }) => {
      updateSourcesCache(qc, (sources) => [...sources.filter((current) => current.id !== source.id), source]);
      if (source.type === "tasks") void runtime?.synchronize();
      if (source.type === "list") void listRuntime?.synchronize();
      if (source.type === "shopping") void shoppingRuntime?.synchronize();
      if (source.type === "reading_list") void readingRuntime?.synchronize();
      if (source.type === "rhythm") void rhythmRuntime?.synchronize();
      if (source.type === "cycle") void cycleRuntime?.synchronize();
      if (source.type === "workout") void workoutRuntime?.synchronize();
      if (source.type === "planner" || source.type === "timetable") void academicRuntime?.synchronize();
      if (source.type === "note") void noteRuntime?.synchronize();
      if (source.type === "calendar") void agendaRuntime?.synchronize();
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

/** Creates a source already structured from a template (gallery). */
export function useCreateFromTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: FromTemplate) => api.post<{ source: SourceWithItems }>("/sources/from-template", body),
    onSuccess: ({ source }) => {
      updateSourcesCache(qc, (sources) => [...sources.filter((current) => current.id !== source.id), source]);
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

export function useUpdateSource() {
  const qc = useQueryClient();
  const { runtime } = useTaskConnection();
  const { runtime: listRuntime } = useListConnection();
  const { runtime: shoppingRuntime } = useShoppingConnection();
  const { runtime: readingRuntime } = useReadingConnection();
  const { runtime: rhythmRuntime } = useRhythmConnection();
  const { runtime: cycleRuntime } = useCycleConnection();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  const { runtime: academicRuntime } = useAcademicConnection();
  const { runtime: noteRuntime } = useNoteConnection();
  const { runtime: agendaRuntime } = useAgendaConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ id, ...body }: UpdateSource & { id: string }) => {
      if (
        await writeTaskIfLocal(
          runtime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await runtime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeListIfLocal(
          listRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await listRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeShoppingIfLocal(
          shoppingRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await shoppingRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeReadingIfLocal(
          readingRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await readingRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeRhythmIfLocal(
          rhythmRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await rhythmRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeCycleIfLocal(
          cycleRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await cycleRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeWorkoutIfLocal(
          workoutRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await workoutRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeAcademicIfLocal(
          academicRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await academicRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeNoteIfLocal(
          noteRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await noteRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source, local: true };
      }
      if (
        await writeAgendaIfLocal(
          agendaRuntime,
          id,
          { type: "source.update", id, source_id: id, data: body },
          cachedSourceType(qc, id),
        )
      ) {
        const source = (await (await agendaRuntime!.store()).sources()).find((entry) => entry.id === id)!;
        return { source: { ...source, items: [] }, local: true };
      }
      return { ...(await api.patch<{ source: SourceWithItems }>(`/sources/${id}`, body)), local: false };
    },
    onSuccess: ({ source, local }) => {
      replaceSource(qc, source, true);
      if (local) return;
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

export function useMutatePlannerConfig(sourceId: string) {
  const qc = useQueryClient();
  const { runtime: academicRuntime } = useAcademicConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: PlannerConfigMutation) => {
      if (
        await writeAcademicIfLocal(
          academicRuntime,
          sourceId,
          {
            type: "planner.config",
            id: sourceId,
            source_id: sourceId,
            data: { source_type: "planner", mutations: [body] },
          },
          cachedSourceType(qc, sourceId),
        )
      ) {
        const source = (await (await academicRuntime!.store()).sources()).find((entry) => entry.id === sourceId)!;
        return {
          config: source.config,
          config_version: Number((source as Source & { config_version?: number }).config_version ?? 0),
          local: true,
        };
      }
      return {
        ...(await api.patch<{ config: Record<string, unknown>; config_version: number }>(
          `/sources/${sourceId}/planner-config`,
          body,
        )),
        local: false,
      };
    },
    onSuccess: ({ config, local }) => {
      updateSourcesCache(qc, (sources) =>
        sources.map((source) => (source.id === sourceId ? { ...source, config } : source)),
      );
      // The local operation is durable before its background sync reaches the server.
      // Refetching now can replace this config with the preceding remote revision.
      if (local) return;
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

export function useMutateTimetableConfig(sourceId: string) {
  const qc = useQueryClient();
  const { runtime: academicRuntime } = useAcademicConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: TimetableConfigMutation) => {
      if (
        await writeAcademicIfLocal(
          academicRuntime,
          sourceId,
          {
            type: "timetable.config",
            id: sourceId,
            source_id: sourceId,
            data: { source_type: "timetable", mutations: [body] },
          },
          cachedSourceType(qc, sourceId),
        )
      ) {
        const source = (await (await academicRuntime!.store()).sources()).find((entry) => entry.id === sourceId)!;
        return {
          config: source.config,
          config_version: Number((source as Source & { config_version?: number }).config_version ?? 0),
          local: true,
        };
      }
      return {
        ...(await api.patch<{ config: Record<string, unknown>; config_version: number }>(
          `/sources/${sourceId}/timetable-config`,
          body,
        )),
        local: false,
      };
    },
    onSuccess: ({ config, local }) => {
      updateSourcesCache(qc, (sources) =>
        sources.map((source) => (source.id === sourceId ? { ...source, config } : source)),
      );
      if (local) return;
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

/**
 * PER-PERSON toggle "shows on Today" (0013): applies to own AND shared sources; a member's choice does not affect
 * the owner's Today.
 */
export function useSetSourceToday() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, show }: { id: string; show: boolean }) =>
      api.post<{ source_id: string; hide_today: boolean }>(`/sources/${id}/today`, { show }),
    onSuccess: ({ source_id, hide_today }) => {
      updateSourcesCache(qc, (sources) =>
        sources.map((source) =>
          source.id === source_id ? { ...source, hide_today: hide_today || undefined } : source,
        ),
      );
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

/** `optimistic: false` keeps the source on screen until the server confirms, for whoever shows the error in place. */
export function useDeleteSource({ optimistic = true }: { optimistic?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: boolean }>(`/sources/${id}`),
    onSuccess: (_result, id) => updateSourcesCache(qc, (sources) => sources.filter((source) => source.id !== id)),
    onMutate: async (id) => {
      if (!optimistic) return;
      await qc.cancelQueries({ queryKey: ["sources"] });
      const prev = qc.getQueryData<SourcesCache>(["sources"]);
      updateSourcesCache(qc, (sources) => sources.filter((source) => source.id !== id));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["sources"], ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["sources"] }),
  });
}

/** Creates an independent source from what the person sees, without checks or sharing. */
export function useCopySource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sourceId: string) =>
      api.post<{ source: SourceWithItems; copied: { events: number; exceptions: number } }>(
        `/sources/${sourceId}/copy`,
        {},
      ),
    onSuccess: ({ source }) => {
      updateSourcesCache(qc, (sources) => [...sources.filter((current) => current.id !== source.id), source]);
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

/**
 * Updates a Rhythm item in the local replica. The first habit is born on the server (the source was just created)
 * and the replica only knows it after the next pull: whoever tapped "Ativar" on the reminder right afterwards got
 * `not_found` and the time was not saved. In that case, waits for the sync in progress plus one more and tries
 * again once, always through the replica: an item deleted here and not yet sent stays deleted. Without network the
 * error goes up to the screen.
 */
async function updateRhythmItemLocally(
  runtime: ReturnType<typeof useRhythmConnection>["runtime"],
  sourceId: string,
  itemId: string,
  data: UpdateItem,
  knownType?: string,
): Promise<boolean> {
  const write = () =>
    writeRhythmIfLocal(runtime, sourceId, { type: "item.update", id: itemId, source_id: sourceId, data }, knownType);
  try {
    return await write();
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "not_found" || !runtime) throw error;
    await runtime.synchronize();
    await runtime.synchronize();
    return write();
  }
}

export function useUpdateItem(defaultSourceId: string) {
  const qc = useQueryClient();
  const { runtime } = useTaskConnection();
  const { runtime: listRuntime } = useListConnection();
  const { runtime: shoppingRuntime } = useShoppingConnection();
  const { runtime: readingRuntime } = useReadingConnection();
  const { runtime: rhythmRuntime } = useRhythmConnection();
  const { runtime: cycleRuntime } = useCycleConnection();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  const { runtime: academicRuntime } = useAcademicConnection();
  const { runtime: noteRuntime } = useNoteConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({
      itemId,
      targetSourceId: sourceId = defaultSourceId,
      remote = false,
      keepalive,
      ...body
    }: UpdateItem & { itemId: string; targetSourceId?: string; remote?: boolean; keepalive?: boolean }) => {
      if (
        !remote &&
        (await writeTaskIfLocal(
          runtime,
          sourceId,
          { type: "item.update", id: itemId, source_id: sourceId, data: body },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await runtime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await writeListIfLocal(
          listRuntime,
          sourceId,
          { type: "item.update", id: itemId, source_id: sourceId, data: body },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await listRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await writeShoppingIfLocal(
          shoppingRuntime,
          sourceId,
          {
            type: "item.update",
            id: itemId,
            source_id: sourceId,
            data: { ...body, payload: body.payload as { preco: number; qtde: number } | undefined },
          },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await shoppingRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await writeReadingIfLocal(
          readingRuntime,
          sourceId,
          { type: "item.update", id: itemId, source_id: sourceId, data: body },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await readingRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await updateRhythmItemLocally(rhythmRuntime, sourceId, itemId, body, cachedSourceType(qc, sourceId)))
      ) {
        const item = (await (await rhythmRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await writeCycleIfLocal(
          cycleRuntime,
          sourceId,
          { type: "item.update", id: itemId, source_id: sourceId, data: body },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await cycleRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await writeWorkoutIfLocal(
          workoutRuntime,
          sourceId,
          { type: "item.update", id: itemId, source_id: sourceId, data: body },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await workoutRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await writeAcademicIfLocal(
          academicRuntime,
          sourceId,
          { type: "item.update", id: itemId, source_id: sourceId, data: body },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await academicRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      if (
        !remote &&
        (await writeNoteIfLocal(
          noteRuntime,
          sourceId,
          { type: "item.update", id: itemId, source_id: sourceId, data: body },
          cachedSourceType(qc, sourceId),
        ))
      ) {
        const item = (await (await noteRuntime!.store()).sources())
          .find((source) => source.id === sourceId)!
          .items.find((entry) => entry.id === itemId)!;
        return { item, local: true };
      }
      return {
        ...(await api.patch<{ item: SourceItem }>(`/sources/${sourceId}/items/${itemId}`, body, { keepalive })),
        local: false,
      };
    },
    onSuccess: async ({ item, local }, { targetSourceId: sourceId = defaultSourceId, remote }) => {
      const type = cachedSourceType(qc, sourceId);
      if (type === "tasks" || type === "rhythm")
        firstActionWritten(qc.getQueryData<User>(["auth", "me"]), type === "tasks" ? "task" : "rhythm", false);
      if (local) return;
      updateSourcesCache(qc, (sources) =>
        sources.map((source) =>
          source.id === sourceId
            ? { ...source, items: source.items.map((current) => (current.id === item.id ? item : current)) }
            : source,
        ),
      );
      await qc.invalidateQueries({ queryKey: ["sources"] });
      if (!remote) return;
      const replicas = {
        tasks: runtime,
        list: listRuntime,
        shopping: shoppingRuntime,
        reading_list: readingRuntime,
        rhythm: rhythmRuntime,
        cycle: cycleRuntime,
        workout: workoutRuntime,
        planner: academicRuntime,
        timetable: academicRuntime,
        note: noteRuntime,
      };
      const replica = replicas[type as keyof typeof replicas];
      if (replica) {
        const wasSyncing = replica.snapshot().syncing;
        await replica.synchronize();
        if (wasSyncing) await replica.synchronize();
      }
    },
  });
}

// removes items from the ["sources"] cache right away (optimistic): deleting no longer has a delay.
function dropItems(qc: ReturnType<typeof useQueryClient>, sourceId: string, ids: Set<string>) {
  updateSourcesCache(qc, (sources) =>
    sources.map((source) =>
      source.id === sourceId ? { ...source, items: source.items.filter((item) => !ids.has(item.id)) } : source,
    ),
  );
}

export function useDeleteItem(sourceId: string) {
  const qc = useQueryClient();
  const { runtime } = useTaskConnection();
  const { runtime: listRuntime } = useListConnection();
  const { runtime: shoppingRuntime } = useShoppingConnection();
  const { runtime: readingRuntime } = useReadingConnection();
  const { runtime: rhythmRuntime } = useRhythmConnection();
  const { runtime: cycleRuntime } = useCycleConnection();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  const { runtime: academicRuntime } = useAcademicConnection();
  const { runtime: noteRuntime } = useNoteConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (itemId: string) => {
      if (
        await writeTaskIfLocal(
          runtime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeListIfLocal(
          listRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeShoppingIfLocal(
          shoppingRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeReadingIfLocal(
          readingRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeRhythmIfLocal(
          rhythmRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeCycleIfLocal(
          cycleRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeWorkoutIfLocal(
          workoutRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeAcademicIfLocal(
          academicRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      if (
        await writeNoteIfLocal(
          noteRuntime,
          sourceId,
          { type: "item.delete", id: itemId, source_id: sourceId },
          cachedSourceType(qc, sourceId),
        )
      )
        return { deleted: true };
      return api.del<{ deleted: boolean }>(`/sources/${sourceId}/items/${itemId}`);
    },
    onMutate: async (itemId) => {
      await qc.cancelQueries({ queryKey: ["sources"] });
      const prev = qc.getQueryData<SourcesCache>(["sources"]);
      dropItems(qc, sourceId, new Set([itemId]));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["sources"], ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["sources"] }),
  });
}

/**
 * Deletes SEVERAL items at once (e.g. "empty" the shopping list). Reuses the per-item DELETE route (narrow
 * mutation, CONTRACTS §10) in parallel and invalidates sources only ONCE at the end.
 */
export function useDeleteItems(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (itemIds: string[]) =>
      Promise.all(itemIds.map((id) => api.del<{ deleted: boolean }>(`/sources/${sourceId}/items/${id}`))),
    onMutate: async (itemIds) => {
      await qc.cancelQueries({ queryKey: ["sources"] });
      const prev = qc.getQueryData<{ sources: SourceWithItems[] }>(["sources"]);
      dropItems(qc, sourceId, new Set(itemIds));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["sources"], ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["sources"] }),
  });
}

/**
 * Seeds the newly created workout (guided setup) in an ATOMIC + IDEMPOTENT transaction in the worker: all sessions
 * + the final config at once. Repeating (retry/double click) does not duplicate.
 */
export function useSeedWorkout(sourceId: string) {
  const qc = useQueryClient();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  return useMutation({
    mutationFn: (body: SeedWorkout) => api.post<{ source: SourceWithItems }>(`/sources/${sourceId}/seed-workout`, body),
    onSuccess: async ({ source }) => {
      replaceSource(qc, source);
      // The Workout screen reads the local replica; without pulling what the server just seeded, it showed the
      // empty state until the next sync (or a page reload).
      await workoutRuntime?.synchronize();
      return qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

/** The hybrid's "+ add": appends an item to a source; invalidates sources so Today reflects it. */
export function useAddItem(sourceId: string) {
  const qc = useQueryClient();
  const { runtime } = useTaskConnection();
  const { runtime: listRuntime } = useListConnection();
  const { runtime: shoppingRuntime } = useShoppingConnection();
  const { runtime: readingRuntime } = useReadingConnection();
  const { runtime: rhythmRuntime } = useRhythmConnection();
  const { runtime: cycleRuntime } = useCycleConnection();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  const { runtime: academicRuntime } = useAcademicConnection();
  const { runtime: noteRuntime } = useNoteConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({
      targetSourceId,
      noteLocalId,
      readingLocalId,
      keepalive,
      ...body
    }: AddItem & { targetSourceId?: string; noteLocalId?: string; readingLocalId?: string; keepalive?: boolean }) => {
      const targetId = targetSourceId ?? sourceId;
      // NoteSource selects this path once per creation. Never switch an uncertain
      // local create to HTTP: the retry must acknowledge the same local identity.
      if (noteLocalId) {
        if (cachedSourceType(qc, targetId) !== "note" || !noteRuntime) throw new Error("note_local_unavailable");
        const store = await noteRuntime.store();
        let item = (await store.sources())
          .find((source) => source.id === targetId)
          ?.items.find((entry) => entry.id === noteLocalId);
        if (!item) {
          if (
            !(await writeNoteIfLocal(
              noteRuntime,
              targetId,
              { type: "item.create", id: noteLocalId, source_id: targetId, data: body },
              "note",
            ))
          )
            throw new Error("note_local_unavailable");
          item = (await store.sources())
            .find((source) => source.id === targetId)
            ?.items.find((entry) => entry.id === noteLocalId);
        }
        if (!item) throw new Error("note_local_unconfirmed");
        return { item, local: true, sourceId: targetId };
      }
      if (readingLocalId) {
        if (cachedSourceType(qc, targetId) !== "reading_list" || !readingRuntime)
          throw new Error("reading_local_unavailable");
        const store = await readingRuntime.store();
        let item = (await store.sources())
          .find((source) => source.id === targetId)
          ?.items.find((entry) => entry.id === readingLocalId);
        if (!item) {
          if (
            !(await writeReadingIfLocal(
              readingRuntime,
              targetId,
              { type: "item.create", id: readingLocalId, source_id: targetId, data: body },
              "reading_list",
            ))
          )
            throw new Error("reading_local_unavailable");
          item = (await store.sources())
            .find((source) => source.id === targetId)
            ?.items.find((entry) => entry.id === readingLocalId);
        }
        if (!item) throw new Error("reading_local_unconfirmed");
        return { item, local: true, sourceId: targetId };
      }
      if (body.request_id)
        return {
          ...(await api.post<{ item: SourceItem }>(`/sources/${targetId}/items`, body, { keepalive })),
          local: false,
          sourceId: targetId,
        };
      const id = crypto.randomUUID();
      if (
        await writeTaskIfLocal(
          runtime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await runtime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeListIfLocal(
          listRuntime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await listRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeShoppingIfLocal(
          shoppingRuntime,
          targetId,
          {
            type: "item.create",
            id,
            source_id: targetId,
            data: { ...body, payload: body.payload as { preco: number; qtde: number } | undefined },
          },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await shoppingRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeReadingIfLocal(
          readingRuntime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await readingRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeRhythmIfLocal(
          rhythmRuntime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await rhythmRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeCycleIfLocal(
          cycleRuntime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await cycleRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeWorkoutIfLocal(
          workoutRuntime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await workoutRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeAcademicIfLocal(
          academicRuntime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await academicRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      if (
        await writeNoteIfLocal(
          noteRuntime,
          targetId,
          { type: "item.create", id, source_id: targetId, data: body },
          cachedSourceType(qc, targetId),
        )
      ) {
        const item = (await (await noteRuntime!.store()).sources())
          .find((source) => source.id === targetId)!
          .items.find((entry) => entry.id === id)!;
        return { item, local: true, sourceId: targetId };
      }
      return {
        ...(await api.post<{ item: SourceItem }>(`/sources/${targetId}/items`, body, { keepalive })),
        local: false,
        sourceId: targetId,
      };
    },
    onSuccess: ({ item, local, sourceId: resultSourceId }) => {
      const type = cachedSourceType(qc, resultSourceId);
      if (type === "tasks" || type === "rhythm")
        firstActionWritten(qc.getQueryData<User>(["auth", "me"]), type === "tasks" ? "task" : "rhythm");
      if (local) return;
      updateSourcesCache(qc, (sources) =>
        sources.map((source) =>
          source.id === resultSourceId
            ? { ...source, items: [...source.items.filter((current) => current.id !== item.id), item] }
            : source,
        ),
      );
      // The item is already in the cache. Waiting here for the sources refetch and the
      // replica pull held the caller until that pull finished: the rhythm save button
      // stayed on "Carregando…" for the whole sync, and a task Enter stayed in flight
      // long enough for the next titles to be dropped. A pull that started before this
      // write still gets a follow-up, so it cannot leave the replica without the item.
      try {
        void qc.invalidateQueries({ queryKey: ["sources"] }).catch(() => {});
        const replicas = {
          tasks: runtime,
          list: listRuntime,
          shopping: shoppingRuntime,
          reading_list: readingRuntime,
          rhythm: rhythmRuntime,
          cycle: cycleRuntime,
          workout: workoutRuntime,
          planner: academicRuntime,
          timetable: academicRuntime,
          note: noteRuntime,
        };
        scheduleReplicaRefresh(replicas[type as keyof typeof replicas]);
      } catch {
        // The item is already stored. A failed refresh is not a failed create.
      }
    },
  });
}

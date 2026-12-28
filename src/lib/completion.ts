import { firstActionWritten } from "./firstAction";
import type { User } from "@shared/types";
// src/lib/completion.ts: the SINGLE completion hook (CONTRACTS §1–2). Today, calendar and source page use THIS hook
// → checking anywhere hits the same source_key. No "done" in local component state (the most destructive mistake in
// React).
//
// Optimistic with rollback + TARGETED invalidation (CONTRACTS §10), free via TanStack Query.

import { useMutation, useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "./api";
import { FRIENDS_KEY } from "./friends";
import type { SetFlag } from "@shared/schemas";
import { inScope, parseKey } from "@shared/keys";
import {
  useLocalTaskAuthors,
  useLocalTaskDoneKeys,
  useLocalTaskSources,
  useTaskConnection,
  writeTaskIfLocal,
} from "./tasks";
import { overlayTaskCompletions } from "@/features/tasks/local/model";
import {
  useLocalListAuthors,
  useLocalListDoneKeys,
  useLocalListSources,
  useListConnection,
  writeListIfLocal,
} from "./lists";
import { overlayListCompletions } from "@/features/list/local/model";
import {
  useLocalShoppingAuthors,
  useLocalShoppingDoneKeys,
  useLocalShoppingSources,
  useShoppingConnection,
  writeShoppingIfLocal,
} from "./shopping";
import { overlayShoppingCompletions } from "@/features/shopping/local/model";
import {
  useLocalReadingAuthors,
  useLocalReadingDoneKeys,
  useLocalReadingFlags,
  useLocalReadingSources,
  useReadingConnection,
  writeReadingIfLocal,
} from "./reading";
import { overlayReadingCompletions } from "@/features/reading/local/model";
import {
  useLocalRhythmAuthors,
  useLocalRhythmDoneKeys,
  useLocalRhythmSources,
  useRhythmConnection,
  writeRhythmIfLocal,
} from "./rhythm";
import { overlayRhythmCompletions } from "@/features/rhythm/local/model";
import {
  useLocalCycleAuthors,
  useLocalCycleDoneKeys,
  useLocalCycleSources,
  useCycleConnection,
  writeCycleIfLocal,
} from "./cycle";
import { overlayCycleCompletions } from "@/features/cycle/local/model";
import {
  useLocalWorkoutAuthors,
  useLocalWorkoutDoneKeys,
  useLocalWorkoutFlags,
  useLocalWorkoutSources,
  useWorkoutConnection,
  writeWorkoutIfLocal,
} from "./workout";
import { overlayWorkoutCompletions } from "@/features/workout/local/model";
import {
  useLocalAcademicAuthors,
  useLocalAcademicDoneKeys,
  useLocalAcademicSources,
  useAcademicConnection,
  writeAcademicIfLocal,
} from "./academic";
import { overlayAcademicCompletions } from "@/features/academic/local/model";

export const ACCOUNT_STREAK_KEY = ["account-streak"] as const;

/**
 * What a check changes outside its own list: the account streak (XP, missions, flame) and the friends' weekly
 * leaderboard. Applies to the direct check and to the device replica one; in the replica, the check becomes a sync
 * operation and the server applies it through the same setCompletion.
 */
export function invalidateAfterMark(qc: Pick<QueryClient, "invalidateQueries">) {
  void qc.invalidateQueries({ queryKey: ACCOUNT_STREAK_KEY });
  void qc.invalidateQueries({ queryKey: FRIENDS_KEY });
}

/** The replica that is only known by its send state (the eight on the device have this shape). */
export interface ReplicaSync {
  snapshot: () => { pending: number; syncing: boolean };
  subscribe: (listener: () => void) => () => void;
}

/**
 * Calls `done` when the replica finishes sending what it had (the check reached the server), or after `timeoutMs`
 * if it cannot (without network, what counts is what is in cache).
 */
export function whenReplicaSettles(replica: ReplicaSync | null | undefined, done: () => void, timeoutMs = 15_000) {
  if (!replica) return;
  let finished = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    stop: () => void = () => {};
  const finish = (fire: boolean) => {
    if (finished) return;
    finished = true;
    stop();
    if (timer) clearTimeout(timer);
    if (fire) done();
  };
  const check = () => {
    const state = replica.snapshot();
    if (state.pending === 0 && !state.syncing) finish(true);
  };
  stop = replica.subscribe(check);
  timer = setTimeout(() => finish(false), timeoutMs);
  // The write already fired the send; if the queue has not emptied yet, wait for the next notice.
  queueMicrotask(check);
}

interface CompletionResponse {
  done_keys: string[];
  /**
   * source_key → user_id of WHO checked last (only in a shared source; empty in a personal one). The UI resolves
   * the id → member's nickname. Never a count/leaderboard (CRITERIOS §3).
   */
  authors: Record<string, string>;
}

// The `select`s live HERE, in the module, never inline in the hook. TanStack v5 only reuses the select result while
// the function REFERENCE is stable; inline, each render returns a `new Set`/`new Map` with a new identity and every
// `useMemo` that depends on it recomputes forever (the workout history index, for example). Hoisting is what makes
// memoization possible.
const toDoneSet = (data: CompletionResponse) => new Set(data.done_keys);
const toAuthors = (data: CompletionResponse) => data.authors ?? {};

const toFlagMap = (d: { flags: ItemFlag[] }): Map<string, Map<string, string | null>> => {
  const m = new Map<string, Map<string, string | null>>();
  for (const f of d.flags) {
    const inner = m.get(f.source_key) ?? new Map<string, string | null>();
    inner.set(f.flag, f.value);
    m.set(f.source_key, inner);
  }
  return m;
};

const completionFetcher = (scopePrefix: string) => () =>
  api.get<CompletionResponse>(`/completion?scope_prefix=${encodeURIComponent(scopePrefix)}`);

/** Set of checked keys of a scope (e.g. week date prefix). */
export function useDoneKeys(scopePrefix: string) {
  const local = useLocalTaskDoneKeys(scopePrefix);
  const taskSources = useLocalTaskSources();
  const localList = useLocalListDoneKeys(scopePrefix);
  const listSources = useLocalListSources();
  const localShopping = useLocalShoppingDoneKeys(scopePrefix);
  const shoppingSources = useLocalShoppingSources();
  const localReading = useLocalReadingDoneKeys(scopePrefix);
  const readingSources = useLocalReadingSources();
  const localRhythm = useLocalRhythmDoneKeys(scopePrefix);
  const rhythmSources = useLocalRhythmSources();
  const localCycle = useLocalCycleDoneKeys(scopePrefix);
  const cycleSources = useLocalCycleSources();
  const localWorkout = useLocalWorkoutDoneKeys(scopePrefix);
  const workoutSources = useLocalWorkoutSources();
  const localAcademic = useLocalAcademicDoneKeys(scopePrefix);
  const academicSources = useLocalAcademicSources();
  const remote = useQuery({
    queryKey: ["completion", scopePrefix],
    queryFn: completionFetcher(scopePrefix),
    select: toDoneSet,
    staleTime: 10_000, // who checked what in a shared source
  });
  let overlaid = new Map([...(remote.data ?? [])].map((key) => [key, true]));
  let changed = false;
  if (local.data && taskSources.data) {
    overlaid = overlayTaskCompletions(
      overlaid,
      new Map([...local.data].map((key) => [key, true])),
      new Set(taskSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localList.data && listSources.data) {
    overlaid = overlayListCompletions(
      overlaid,
      new Map([...localList.data].map((key) => [key, true])),
      new Set(listSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localShopping.data && shoppingSources.data) {
    overlaid = overlayShoppingCompletions(
      overlaid,
      new Map([...localShopping.data].map((key) => [key, true])),
      new Set(shoppingSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localReading.data && readingSources.data) {
    overlaid = overlayReadingCompletions(
      overlaid,
      new Map([...localReading.data].map((key) => [key, true])),
      new Set(readingSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localRhythm.data && rhythmSources.data) {
    overlaid = overlayRhythmCompletions(
      overlaid,
      new Map([...localRhythm.data].map((key) => [key, true])),
      new Set(rhythmSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localCycle.data && cycleSources.data) {
    overlaid = overlayCycleCompletions(
      overlaid,
      new Map([...localCycle.data].map((key) => [key, true])),
      new Set(cycleSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localWorkout.data && workoutSources.data) {
    overlaid = overlayWorkoutCompletions(
      overlaid,
      new Map([...localWorkout.data].map((key) => [key, true])),
      new Set(workoutSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localAcademic.data && academicSources.data) {
    overlaid = overlayAcademicCompletions(
      overlaid,
      new Map([...localAcademic.data].map((key) => [key, true])),
      new Set(academicSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (!changed) return remote;
  return { ...remote, data: new Set(overlaid.keys()), isLoading: false, isPending: false, status: "success" as const };
}

/**
 * "Who checked" by key (same cache as useDoneKeys: same queryKey, only the select changes, so it does NOT fire an
 * extra request). Map source_key → user_id of who checked last.
 */
export function useAuthors(scopePrefix: string) {
  const local = useLocalTaskAuthors(scopePrefix);
  const taskSources = useLocalTaskSources();
  const localList = useLocalListAuthors(scopePrefix);
  const listSources = useLocalListSources();
  const localShopping = useLocalShoppingAuthors(scopePrefix);
  const shoppingSources = useLocalShoppingSources();
  const localReading = useLocalReadingAuthors(scopePrefix);
  const readingSources = useLocalReadingSources();
  const localRhythm = useLocalRhythmAuthors(scopePrefix);
  const rhythmSources = useLocalRhythmSources();
  const localCycle = useLocalCycleAuthors(scopePrefix);
  const cycleSources = useLocalCycleSources();
  const localWorkout = useLocalWorkoutAuthors(scopePrefix);
  const workoutSources = useLocalWorkoutSources();
  const localAcademic = useLocalAcademicAuthors(scopePrefix);
  const academicSources = useLocalAcademicSources();
  const remote = useQuery({
    queryKey: ["completion", scopePrefix],
    queryFn: completionFetcher(scopePrefix),
    select: toAuthors,
    staleTime: 10_000, // same query as useDoneKeys: the staleTime has to match, otherwise they fight
  });
  let overlaid = new Map(Object.entries(remote.data ?? {}));
  let changed = false;
  if (local.data && taskSources.data) {
    overlaid = overlayTaskCompletions(
      overlaid,
      new Map(Object.entries(local.data)),
      new Set(taskSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localList.data && listSources.data) {
    overlaid = overlayListCompletions(
      overlaid,
      new Map(Object.entries(localList.data)),
      new Set(listSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localShopping.data && shoppingSources.data) {
    overlaid = overlayShoppingCompletions(
      overlaid,
      new Map(Object.entries(localShopping.data)),
      new Set(shoppingSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localReading.data && readingSources.data) {
    overlaid = overlayReadingCompletions(
      overlaid,
      new Map(Object.entries(localReading.data)),
      new Set(readingSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localRhythm.data && rhythmSources.data) {
    overlaid = overlayRhythmCompletions(
      overlaid,
      new Map(Object.entries(localRhythm.data)),
      new Set(rhythmSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localCycle.data && cycleSources.data) {
    overlaid = overlayCycleCompletions(
      overlaid,
      new Map(Object.entries(localCycle.data)),
      new Set(cycleSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localWorkout.data && workoutSources.data) {
    overlaid = overlayWorkoutCompletions(
      overlaid,
      new Map(Object.entries(localWorkout.data)),
      new Set(workoutSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  if (localAcademic.data && academicSources.data) {
    overlaid = overlayAcademicCompletions(
      overlaid,
      new Map(Object.entries(localAcademic.data)),
      new Set(academicSources.data.map((source) => source.id)),
    );
    changed = true;
  }
  const data = changed ? Object.fromEntries(overlaid) : undefined;
  return data === undefined
    ? remote
    : { ...remote, data, isLoading: false, isPending: false, status: "success" as const };
}

export interface ItemFlag {
  source_key: string;
  flag: string;
  value: string | null;
}

/** Flags of a source's items, for the 3-state reading_list (read, rereading). */
export function useItemFlags(sourceId: string) {
  const qc = useQueryClient();
  const local = useLocalReadingFlags(sourceId);
  const localWorkout = useLocalWorkoutFlags(sourceId);
  const remote = useQuery({
    queryKey: ["flags", sourceId],
    queryFn: () => api.get<{ flags: ItemFlag[] }>(`/completion/flags?source_id=${encodeURIComponent(sourceId)}`),
    select: toFlagMap,
  });
  const sourceType = qc
    .getQueryData<{ sources: { id: string; type: string }[] }>(["sources"])
    ?.sources.find((source) => source.id === sourceId)?.type;
  if (sourceType === "workout" && localWorkout.data)
    return { ...remote, data: localWorkout.data, isLoading: false, isPending: false, status: "success" as const };
  if (sourceType === "reading_list" && local.data)
    return { ...remote, data: local.data, isLoading: false, isPending: false, status: "success" as const };
  return remote;
}

export function useSetFlag(sourceId: string) {
  const qc = useQueryClient();
  const { runtime: readingRuntime } = useReadingConnection();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  return useMutation({
    mutationFn: async (body: SetFlag) => {
      if (
        body.flag === "highlight" &&
        (await writeReadingIfLocal(
          readingRuntime,
          sourceId,
          {
            type: "flag.set",
            id: body.source_key,
            source_id: sourceId,
            data: { source_key: body.source_key, flag: "highlight", value: body.value ?? null },
          },
          undefined,
        ))
      )
        return { ...body, local: true };
      if (
        await writeWorkoutIfLocal(
          workoutRuntime,
          sourceId,
          {
            type: "flag.set",
            id: `${body.source_key}|${body.flag}`,
            source_id: sourceId,
            data: { source_key: body.source_key, flag: body.flag, value: body.value ?? null },
          },
          undefined,
        )
      )
        return { ...body, local: true };
      return api.post<{ source_key: string; flag: string; value: string | null }>("/completion/flag", body);
    },
    onMutate: async (body: SetFlag) => {
      const value = body.value ?? null;
      // Same optimistic rollback as the toggle (CONTRACTS §10). Workout saves load AND reps per set on blur:
      // without this, each filled field refetched ALL the source's flags.
      const key = ["flags", sourceId] as const;
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<{ flags: ItemFlag[] }>(key);
      qc.setQueryData<{ flags: ItemFlag[] }>(key, (old) => {
        const flags = (old?.flags ?? []).filter((f) => !(f.source_key === body.source_key && f.flag === body.flag));
        if (value !== null) flags.push({ source_key: body.source_key, flag: body.flag, value });
        return { flags };
      });
      return { prev };
    },
    onError: (_err, _body, ctx) => {
      if (ctx?.prev) qc.setQueryData(["flags", sourceId], ctx.prev); // rollback
    },
    onSettled: (data) => {
      if (data && "local" in data && data.local) return;
      void qc.invalidateQueries({ queryKey: ["flags", sourceId] });
    },
  });
}

/** Shared toggle. The `scopePrefix` directs which cache to invalidate (targeted, not global). */
/**
 * Local "done" mirrors (`<type>-local`, …, "done", prefix) of the replica that holds this key's source, found
 * through the replica's own source list.
 */
function localDoneQueries(qc: QueryClient, sourceKey: string) {
  let sourceId: string;
  try {
    sourceId = parseKey(sourceKey).sourceId;
  } catch {
    return [];
  }
  const cache = qc.getQueryCache();
  const owner = cache.findAll({
    predicate: (query) => {
      const [name, , part] = query.queryKey;
      const data = query.state.data;
      return (
        typeof name === "string" &&
        name.endsWith("-local") &&
        part === "sources" &&
        Array.isArray(data) &&
        data.some((source: { id?: string }) => source?.id === sourceId)
      );
    },
  })[0]?.queryKey[0];
  if (!owner) return [];
  return cache.findAll({
    predicate: (query) =>
      query.queryKey[0] === owner &&
      query.queryKey[2] === "done" &&
      inScope(sourceKey, typeof query.queryKey[3] === "string" ? query.queryKey[3] : ""),
  });
}

function setLocalDone(qc: QueryClient, queries: Query[], sourceKey: string, done: boolean) {
  for (const query of queries) {
    qc.setQueryData<Set<string>>(query.queryKey, (old) => {
      if (!old) return old;
      const next = new Set(old);
      if (done) next.add(sourceKey);
      else next.delete(sourceKey);
      return next;
    });
  }
}

export function useToggleCompletion(scopePrefix: string) {
  const qc = useQueryClient();
  const { runtime } = useTaskConnection();
  const { runtime: listRuntime } = useListConnection();
  const { runtime: shoppingRuntime } = useShoppingConnection();
  const { runtime: rhythmRuntime } = useRhythmConnection();
  const { runtime: readingRuntime } = useReadingConnection();
  const { runtime: cycleRuntime } = useCycleConnection();
  const { runtime: workoutRuntime } = useWorkoutConnection();
  const { runtime: academicRuntime } = useAcademicConnection();
  const key = ["completion", scopePrefix] as const;

  return useMutation({
    networkMode: "always",
    mutationFn: async (vars: { source_key: string; done: boolean }) => {
      let sourceId: string;
      try {
        sourceId = parseKey(vars.source_key).sourceId;
      } catch {
        return { ...(await api.post<typeof vars>("/completion/toggle", vars)), local: false };
      }
      if (
        await writeTaskIfLocal(runtime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "task" as const };
      if (
        await writeListIfLocal(listRuntime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "list" as const };
      if (
        await writeShoppingIfLocal(shoppingRuntime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "shopping" as const };
      if (
        await writeReadingIfLocal(readingRuntime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "reading" as const };
      if (
        await writeRhythmIfLocal(rhythmRuntime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "rhythm" as const };
      if (
        await writeCycleIfLocal(cycleRuntime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "cycle" as const };
      if (
        await writeWorkoutIfLocal(workoutRuntime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "workout" as const };
      if (
        await writeAcademicIfLocal(academicRuntime, sourceId, {
          type: "completion.set",
          id: vars.source_key,
          source_id: sourceId,
          data: vars,
        })
      )
        return { ...vars, local: true, localKind: "academic" as const };
      return { ...(await api.post<typeof vars>("/completion/toggle", vars)), local: false };
    },

    onMutate: async ({ source_key, done }) => {
      await qc.cancelQueries({ queryKey: key });
      // In sources with a replica on the device, the local mirror overrides the remote one in useDoneKeys: the
      // optimistic value must go into it too. Canceling the in-flight reread prevents it, having been read before
      // this write, from erasing the check (the "lost" tap when checking sets in a row in workout).
      const localDone = localDoneQueries(qc, source_key);
      await Promise.all(localDone.map((query) => qc.cancelQueries({ queryKey: query.queryKey, exact: true })));
      const prevLocal = localDone.map(
        (query) => [query.queryKey, qc.getQueryData<Set<string>>(query.queryKey)] as const,
      );
      setLocalDone(qc, localDone, source_key, done);
      const prev = qc.getQueryData<CompletionResponse>(key);
      qc.setQueryData<CompletionResponse>(key, (old) => {
        const set = new Set(old?.done_keys ?? []);
        if (done) set.add(source_key);
        else set.delete(source_key);
        // preserves `authors` (who checked): the onSettled refetch brings the real author of the check
        return { done_keys: [...set], authors: old?.authors ?? {} };
      });
      return { prev, prevLocal };
    },

    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev); // rollback
      for (const [queryKey, data] of ctx?.prevLocal ?? []) qc.setQueryData(queryKey, data);
    },

    onSuccess: (data, vars) => {
      if (vars.done) firstActionWritten(qc.getQueryData<User>(["auth", "me"]), "task", false);
      if (!data.local) return;
      // The local projection is the source of truth for offline areas. Update the mirror already on screen as soon
      // as the durable write finishes; waiting for the next invalidation cycle made the optimistic check disappear
      // for a frame before returning (the "blink" noticed on Today).
      setLocalDone(qc, localDoneQueries(qc, vars.source_key), vars.source_key, vars.done);
    },

    onSettled: (data, _error, vars) => {
      invalidateAfterMark(qc);
      if (data?.local) {
        // On the replica, the server only applies the check when the send finishes: reread again then.
        const replicas = {
          task: runtime,
          list: listRuntime,
          shopping: shoppingRuntime,
          reading: readingRuntime,
          rhythm: rhythmRuntime,
          cycle: cycleRuntime,
          workout: workoutRuntime,
          academic: academicRuntime,
        } as Record<string, ReplicaSync | null | undefined>;
        const kind = "localKind" in data ? data.localKind : undefined;
        whenReplicaSettles(kind ? replicas[kind] : null, () => invalidateAfterMark(qc));
        return;
      }
      // Invalidates the whole FAMILY ["completion", *]: Today uses the scope "" and source pages use their own
      // scopes (week-…, date). Invalidating only the local scope left the other screen with the old mirror for up
      // to staleTime (CONTRACTS §1 at the cache layer).
      void qc.invalidateQueries({ queryKey: ["completion"] });
      // The Rhythm streak is derived from the checks: checking the last item of the day closes the day and changes
      // the number. Invalidate the FAMILY ["rhythm-streak", *]: rebuilding the key with the sourceId here would
      // invalidate a key that may not exist, which is exactly how the app's cache already went stale once
      // (invalidation does not complain about a nonexistent key).
      void qc.invalidateQueries({ queryKey: ["rhythm-streak"] });
      // FL1: checking "read" may have cleared the highlight on the server (reading_list: CONTRACTS §6,
      // worker/routes/completion.ts). The client does not need to know the rule, only mirror it (CONTRACTS §1):
      // invalidates THIS source's flags so "Continuar" (Today) and the shelf/list do not end up with the book
      // crossed out AND highlighted at the same time.
      try {
        void qc.invalidateQueries({ queryKey: ["flags", parseKey(vars.source_key).sourceId] });
      } catch {
        /* malformed key: nothing to invalidate (the POST would already have returned 422) */
      }
    },
  });
}

export interface RhythmStreakResponse {
  current: number;
  best: number;
  today: { programmed: number; done: number };
  week: Array<{
    date: string;
    state: "rest" | "future" | "complete" | "partial" | "open";
    programmed: number;
    done: number;
  }>;
  recognized_days: number;
  milestones: Array<{ days: number; achieved_at: string }>;
  new_milestones: number[];
  considered_since: string;
  progress_hidden: boolean;
  celebrations_hidden: boolean;
}

/**
 * THE RHYTHM PROGRESS (2026-09-03): week, recognized complete days and milestones. Read-only, computed on the
 * server: the client does not know the rule, only mirrors it (CONTRACTS §1).
 */
export function useRhythmStreak(sourceId: string | null | undefined) {
  const { state } = useRhythmConnection();
  const qc = useQueryClient();
  // Recalculates when checks made offline/on the replica reach the server (queue from >0 to 0). The load's first
  // sync changes nothing on the server: redoing the query there was the duplicate call per load (#90 B6).
  const hadPending = useRef(false);
  useEffect(() => {
    if (state.pending > 0) {
      hadPending.current = true;
      return;
    }
    if (sourceId && hadPending.current && state.ready && !state.syncing) {
      hadPending.current = false;
      void qc.invalidateQueries({ queryKey: ["rhythm-streak", sourceId] });
    }
  }, [qc, sourceId, state.pending, state.ready, state.revision, state.syncing]);
  return useQuery({
    queryKey: ["rhythm-streak", sourceId],
    enabled: !!sourceId,
    queryFn: () => api.get<RhythmStreakResponse>(`/completion/rhythm-streak?source_id=${sourceId}`),
  });
}

export interface AccountStreakResponse {
  current: number;
  best: number;
  /** Credit day in the account time zone. Older servers did not send this date. */
  today?: string;
  today_credited: boolean;
  week: Array<{ date: string; state: "credited" | "missed" | "frozen" | "repaired" | "rest" | "open" | "future" }>;
  progress_hidden: boolean;
  celebrations_hidden: boolean;
  yesterday: "credited" | "missed" | "frozen" | "repaired" | "rest" | "open" | "future";
  freezes: { available: number; cap: number };
  recovery: { missed: string; done: number; needed: number; streak: number } | null;
  /** Planned credits of today by source type (rhythm, tasks, list, cycle, planner, workout…). */
  today_counts: Record<string, number>;
  complete_days: number;
  level: { level: number; xp: number; into: number; span: number; up_today: boolean };
  card: { days: number; target: number; complete: boolean };
  /** XP earned in the current week (Monday to Sunday): the leaderboard among friends. */
  week_xp: number;
  nudged_by: (string | null)[];
  /** Streak milestones: earned (forever), the one announced today and the next one. */
  milestones: { achieved: number[]; today: number | null; next: number | null };
  reward: {
    cards_to_next: number;
    cooldown_until: string | null;
    premium_until: string | null;
    granted_today: "premium_days" | "freezes" | null;
    is_premium: boolean;
  };
  missions: {
    kind: "xp" | "rhythm_count" | "rhythm_full" | "task" | "reading" | "workout" | "early";
    target: number;
    progress: number;
    done: boolean;
  }[];
  /** Days on which the account counted the day, consecutive or not; absent on an old server. */
  credited_days?: number;
  /** XP balance (accumulated minus already spent) and the freeze exchange; absent on an old server. */
  xp_balance?: number;
  freeze?: { price: number; bought_today: boolean };
  /** Planned pause (Premium); absent on an old server. */
  pause?: { days: string[]; used: number; limit: number; allowed: boolean };
}

/** Planned pause: starts or ends; the response is the already updated streak. */
export function usePauseStreak() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { start: string; days: number } | null) =>
      body
        ? api.post<AccountStreakResponse>("/completion/account-streak/pause", body)
        : api.del<AccountStreakResponse>("/completion/account-streak/pause"),
    onSuccess: (data) => {
      qc.setQueryData(ACCOUNT_STREAK_KEY, data);
    },
  });
}

/**
 * THE ACCOUNT STREAK (ARCHITECTURE §13), computed on the server from the credits recorded with each check. Rhythm
 * checks go through the replica: recalculates when the queue empties.
 */
// Flame right away (2026-11-28): the check of a practice scheduled for today reaches the server a few seconds later
// (Rhythm queue). Until then, streak reads already show the day as counted (or discounted, if today's last practice
// was unchecked); past the deadline, the server prevails.
const OPTIMISTIC_CREDIT_MS = 15_000;
let optimisticCredit: { day: string; credited: boolean; until: number } | null = null;

function withTodayCredit(data: AccountStreakResponse, credited: boolean): AccountStreakResponse {
  if (data.today_credited === credited) return data;
  const current = credited ? data.current + 1 : Math.max(0, data.current - 1);
  return {
    ...data,
    current,
    best: Math.max(data.best, current),
    today_credited: credited,
    week: data.week.map((day) =>
      day.date === data.today ? { ...day, state: credited ? ("credited" as const) : ("open" as const) } : day,
    ),
  };
}

/** Checks (or unchecks the last) Rhythm practice scheduled for `day`: the streak changes immediately. */
export function setTodayCreditOptimistically(qc: QueryClient, day: string, credited: boolean) {
  optimisticCredit = { day, credited, until: Date.now() + OPTIMISTIC_CREDIT_MS };
  qc.setQueryData<AccountStreakResponse>(ACCOUNT_STREAK_KEY, (data) =>
    data && data.today === day ? withTodayCredit(data, credited) : data,
  );
}

async function fetchAccountStreak(): Promise<AccountStreakResponse> {
  const data = await api.get<AccountStreakResponse>("/completion/account-streak");
  const pending = optimisticCredit;
  if (!pending || Date.now() > pending.until) {
    optimisticCredit = null;
    return data;
  }
  return data.today === pending.day ? withTodayCredit(data, pending.credited) : data;
}

export function useAccountStreak(enabled = true) {
  const { state } = useRhythmConnection();
  const qc = useQueryClient();
  const hadPending = useRef(false);
  const lastPending = useRef(0);
  useEffect(() => {
    // A send reached the server but the queue still has something (the person checked and then enabled the
    // reminder): reread now, without waiting for the queue to empty, otherwise the streak stays at 0 for a few
    // seconds.
    const sent = state.pending > 0 && state.pending < lastPending.current;
    lastPending.current = state.pending;
    if (sent) void qc.invalidateQueries({ queryKey: ACCOUNT_STREAK_KEY });
    if (state.pending > 0) {
      hadPending.current = true;
      return;
    }
    if (hadPending.current && state.ready && !state.syncing) {
      hadPending.current = false;
      void qc.invalidateQueries({ queryKey: ACCOUNT_STREAK_KEY });
      // The read right after the send may arrive before the check appears to it and return the old streak, which
      // stayed on screen until reload. A second read, a little later, gets it right.
      window.setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ACCOUNT_STREAK_KEY });
      }, 2500);
    }
  }, [qc, state.pending, state.ready, state.revision, state.syncing]);
  return useQuery({
    queryKey: ACCOUNT_STREAK_KEY,
    enabled,
    queryFn: fetchAccountStreak,
  });
}

export interface HistoryEntry {
  completed_at: string;
  title: string;
  source_title: string | null;
  /** Source type; absent in the response of an old server. */
  source_type?: string | null;
  color: string | null;
}

/** History of what was completed (read-only): items checked in the last `days` days, newest first. */
export function useHistory(days = 30, enabled = true) {
  return useQuery({
    queryKey: ["history", days],
    enabled,
    queryFn: () => api.get<{ entries: HistoryEntry[] }>(`/completion/history?days=${days}`),
    select: (d) => d.entries,
  });
}

import { firstActionWritten } from "./firstAction";
import type { User } from "@shared/types";
// src/lib/completion.ts — hook ÚNICO de conclusão (CONTRACTS §1–2).
// Today, calendário e página-fonte usam ESTE hook → marcar em qualquer lugar bate na mesma
// source_key. Nada de "done" em estado local de componente (o erro mais destrutivo no React).
//
// Otimista com reversão + invalidação ALVO (CONTRACTS §10), de graça via TanStack Query.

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

/** O que uma marca muda fora da própria lista: sequência da conta (XP, missões, chama) e o placar
 *  semanal dos amigos. Vale para a marca direta e para a da réplica do aparelho; na réplica, a
 *  marca vira operação de sync e o servidor a aplica pela mesma setCompletion. */
export function invalidateAfterMark(qc: Pick<QueryClient, "invalidateQueries">) {
  void qc.invalidateQueries({ queryKey: ACCOUNT_STREAK_KEY });
  void qc.invalidateQueries({ queryKey: FRIENDS_KEY });
}

/** A réplica que só se conhece pelo estado de envio (as oito do aparelho têm este formato). */
export interface ReplicaSync {
  snapshot: () => { pending: number; syncing: boolean };
  subscribe: (listener: () => void) => () => void;
}

/** Chama `done` quando a réplica termina de enviar o que tinha (a marca chegou ao servidor), ou
 *  depois de `timeoutMs` se ela não consegue (sem rede, o que vale é o que está em cache). */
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
  // A gravação já disparou o envio; se a fila ainda não esvaziou, espera o próximo aviso.
  queueMicrotask(check);
}

interface CompletionResponse {
  done_keys: string[];
  /** source_key → user_id de QUEM marcou por último (só em fonte compartilhada; vazio na
   *  pessoal). A UI resolve o id → apelido do membro. Nunca é contagem/placar (CRITERIOS §3). */
  authors: Record<string, string>;
}

// Os `select` moram AQUI, no módulo — nunca inline no hook. O TanStack v5 só reaproveita o
// resultado do select enquanto a REFERÊNCIA da função for estável; inline, cada render devolve um
// `new Set`/`new Map` com identidade nova e todo `useMemo` que dependa disso recomputa pra sempre
// (o índice de histórico do treino, por exemplo). Hoistar é o que torna a memoização possível.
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

/** Conjunto de chaves marcadas de um escopo (ex: prefixo de data da semana). */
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
    staleTime: 10_000, // quem marcou o quê numa fonte compartilhada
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

/** "Quem marcou" por chave (mesmo cache de useDoneKeys — queryKey igual, só o select muda,
 *  então NÃO dispara request extra). Mapa source_key → user_id de quem marcou por último. */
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
    staleTime: 10_000, // mesma query do useDoneKeys: o staleTime tem que bater, senão brigam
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

/** Flags de itens de uma fonte — p/ reading_list 3-estados (lido, relendo). */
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
      // Mesma reversão otimista do toggle (CONTRACTS §10). O treino grava carga E reps por
      // série no blur — sem isto, cada campo preenchido refazia o fetch de TODAS as flags da fonte.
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
      if (ctx?.prev) qc.setQueryData(["flags", sourceId], ctx.prev); // reversão
    },
    onSettled: (data) => {
      if (data && "local" in data && data.local) return;
      void qc.invalidateQueries({ queryKey: ["flags", sourceId] });
    },
  });
}

/** Toggle compartilhado. O `scopePrefix` direciona qual cache invalidar (alvo, não global). */
/** Espelhos locais de "feito" (`<tipo>-local`, …, "done", prefixo) da réplica que guarda a fonte
 *  desta chave, achada pela lista de fontes da própria réplica. */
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
      // Nas fontes com réplica no aparelho, o espelho local cobre o remoto no useDoneKeys: o
      // otimista precisa entrar nele também. Cancelar a releitura em voo impede que ela, lida antes
      // desta gravação, apague a marca (o toque "perdido" ao marcar séries seguidas no treino).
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
        // preserva `authors` (quem marcou) — o refetch do onSettled traz o autor real da marca
        return { done_keys: [...set], authors: old?.authors ?? {} };
      });
      return { prev, prevLocal };
    },

    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev); // reversão
      for (const [queryKey, data] of ctx?.prevLocal ?? []) qc.setQueryData(queryKey, data);
    },

    onSuccess: (data, vars) => {
      if (vars.done) firstActionWritten(qc.getQueryData<User>(["auth", "me"]), "task", false);
      if (!data.local) return;
      // A projeção local é a fonte de verdade para áreas offline. Atualize o espelho que já está
      // em tela assim que a gravação durável termina; esperar o próximo ciclo de invalidação fazia
      // a marca otimista desaparecer por um quadro antes de voltar (o “piscar” percebido no Hoje).
      setLocalDone(qc, localDoneQueries(qc, vars.source_key), vars.source_key, vars.done);
    },

    onSettled: (data, _error, vars) => {
      invalidateAfterMark(qc);
      if (data?.local) {
        // Na réplica, o servidor só aplica a marca quando o envio termina: relê de novo nessa hora.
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
      // Invalida a FAMÍLIA inteira ["completion", *]: o Today usa o escopo "" e as páginas de fonte
      // usam escopos próprios (week-…, data). Invalidar só o escopo local deixava a outra tela com o
      // espelho velho por até staleTime (CONTRACTS §1 na camada de cache).
      void qc.invalidateQueries({ queryKey: ["completion"] });
      // A sequência do Ritmo é derivada das marcas: marcar o último item do dia fecha o dia e
      // muda o número. Invalida a FAMÍLIA ["rhythm-streak", *] — remontar a chave com o sourceId
      // aqui seria invalidar uma chave que pode não existir, que é exatamente como o cache do app
      // já ficou velho uma vez (a invalidação não reclama de chave inexistente).
      void qc.invalidateQueries({ queryKey: ["rhythm-streak"] });
      // FL1: marcar "lido" pode ter limpado o destaque no servidor (reading_list — CONTRACTS §6,
      // worker/routes/completion.ts). O cliente não precisa saber a regra, só espelhar (CONTRACTS
      // §1): invalida as flags DESSA fonte pra "Continuar" (Today) e a estante/lista não ficarem
      // com o livro riscado E destacado ao mesmo tempo.
      try {
        void qc.invalidateQueries({ queryKey: ["flags", parseKey(vars.source_key).sourceId] });
      } catch {
        /* chave malformada: nada a invalidar (o POST já teria voltado 422) */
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

/** O PROGRESSO DO RITMO (2026-09-03): semana, dias completos reconhecidos e marcos. Read-only,
 *  calculado no servidor — o cliente não sabe a regra, só espelha (CONTRACTS §1). */
export function useRhythmStreak(sourceId: string | null | undefined) {
  const { state } = useRhythmConnection();
  const qc = useQueryClient();
  // Recalcula quando as marcas feitas offline/na réplica chegam ao servidor (fila de >0 para 0).
  // O primeiro sync da carga não muda nada no servidor: refazer a consulta ali era a chamada
  // duplicada por carga (#90 B6).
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
  /** Dia do crédito no fuso da conta. Servidores anteriores não enviavam esta data. */
  today?: string;
  today_credited: boolean;
  week: Array<{ date: string; state: "credited" | "missed" | "frozen" | "repaired" | "rest" | "open" | "future" }>;
  progress_hidden: boolean;
  celebrations_hidden: boolean;
  yesterday: "credited" | "missed" | "frozen" | "repaired" | "rest" | "open" | "future";
  freezes: { available: number; cap: number };
  recovery: { missed: string; done: number; needed: number; streak: number } | null;
  /** Créditos planejados de hoje por tipo de fonte (rhythm, tasks, list, cycle, planner, workout…). */
  today_counts: Record<string, number>;
  complete_days: number;
  level: { level: number; xp: number; into: number; span: number; up_today: boolean };
  card: { days: number; target: number; complete: boolean };
  /** XP ganho na semana corrente (segunda a domingo): o placar entre amigos. */
  week_xp: number;
  nudged_by: (string | null)[];
  /** Marcos da sequência: ganhos (para sempre), o anunciado hoje e o próximo. */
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
  /** Dias em que a conta contou o dia, seguidos ou não; ausente em servidor antigo. */
  credited_days?: number;
  /** Saldo de XP (o acumulado menos o já trocado) e a troca por congelamento; ausentes em servidor antigo. */
  xp_balance?: number;
  freeze?: { price: number; bought_today: boolean };
  /** Pausa planejada (Premium); ausente em servidor antigo. */
  pause?: { days: string[]; used: number; limit: number; allowed: boolean };
}

/** Pausa planejada: começa ou encerra; a resposta é a sequência já atualizada. */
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

/** A SEQUÊNCIA DA CONTA (ARCHITECTURE §13), calculada no servidor a partir dos créditos gravados
 *  com cada marca. Marcas do Ritmo passam pela réplica: recalcula quando a fila esvazia. */
// Chama na hora (2026-11-28): a marca de uma prática programada para hoje chega ao servidor alguns
// segundos depois (fila do Ritmo). Até lá, as leituras da sequência já mostram o dia como contado
// (ou descontado, se a última prática de hoje foi desmarcada); passado o prazo, vale o servidor.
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

/** Marca (ou desmarca a última) prática do Ritmo programada para `day`: a sequência muda já. */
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
    // Um envio chegou ao servidor mas a fila ainda tem coisa (a pessoa marcou e logo ativou o
    // lembrete): relê já, sem esperar a fila esvaziar, senão a sequência fica uns segundos em 0.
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
      // A leitura logo depois do envio pode chegar antes de a marca aparecer para ela e devolver a
      // sequência antiga, que ficava na tela até recarregar. Uma segunda leitura, pouco depois, acerta.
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
  /** Tipo da fonte; ausente em resposta de servidor antigo. */
  source_type?: string | null;
  color: string | null;
}

/** Histórico do concluído (read-only): itens marcados nos últimos `days` dias, recentes primeiro. */
export function useHistory(days = 30, enabled = true) {
  return useQuery({
    queryKey: ["history", days],
    enabled,
    queryFn: () => api.get<{ entries: HistoryEntry[] }>(`/completion/history?days=${days}`),
    select: (d) => d.entries,
  });
}

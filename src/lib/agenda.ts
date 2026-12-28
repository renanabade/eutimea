// src/lib/agenda.ts — calendário (agenda_events) via TanStack Query.
// As ocorrências são expandidas no servidor a partir da recorrência (CONTRACTS §7).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { AgendaEvent, AgendaOccurrence } from "@shared/types";
import type { CreateEvent, UpdateEvent, CreateException } from "@shared/schemas";
import { normalizeCalendarLink } from "@shared/calendarLink";
import { api, ApiError } from "./api";
import { beginNativeGoogleCalendar, isNativeApp } from "./native";
import { readJourney } from "@/features/onboarding/journey";
import { recordOnboardingJourney } from "@/features/onboarding/journeyMetrics";
import { useAuth } from "./auth";
import { agendaRuntime, type AgendaConnection, type AgendaRuntime } from "@/features/agenda/local/runtime";
import type { AgendaLocalChange, AgendaSyncDocument } from "@shared/agenda/sync";
import { ownsSource } from "./localSource";

export type IcsPreviewState = "ready" | "duplicate" | "conflict" | "unsupported";
export interface IcsPreviewEvent {
  id: string;
  uid: string;
  title: string;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: boolean;
  recurrence: Record<string, unknown> | null;
  issues: string[];
  state: IcsPreviewState;
  conflict_with: string | null;
}
export interface IcsPreviewResponse {
  name: string | null;
  events: IcsPreviewEvent[];
  counts: Record<IcsPreviewState, number>;
}

export interface GoogleCalendarStatus {
  configured: boolean;
  connected: boolean;
  email: string | null;
  source_id: string | null;
  last_synced_at: string | null;
  error: string | null;
  has_cached_events: boolean;
  needs_reconnect: boolean;
}

const GOOGLE_STATUS_KEY = ["google-calendar", "status"] as const;

/** D1 returns UTC without a suffix; retain explicit offsets in ISO timestamps. */
export function googleCalendarSyncDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date : null;
}
const EMPTY_AGENDA_CONNECTION: AgendaConnection = {
  ready: false,
  pending: 0,
  blocked: 0,
  syncing: false,
  online: false,
  revision: 0,
  error: null,
};
const emptyAgendaSnapshot = () => EMPTY_AGENDA_CONNECTION;
const emptyAgendaSubscribe = () => () => {};

export function useAgendaConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? agendaRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(
    runtime?.subscribe ?? emptyAgendaSubscribe,
    runtime?.snapshot ?? emptyAgendaSnapshot,
  );
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}

export async function writeAgendaIfLocal(
  runtime: AgendaRuntime | null,
  sourceId: string,
  change: AgendaLocalChange,
  knownType?: string,
) {
  if (knownType && knownType !== "calendar") return false;
  if (!runtime || !(await ownsSource(() => runtime.isAgendaSource(sourceId)))) return false;
  await runtime.write(change);
  return true;
}

async function agendaDocuments(runtime: AgendaRuntime) {
  return (await runtime.store()).documents();
}

function liveEvent(documents: AgendaSyncDocument[], id: string) {
  return documents.find(
    (doc): doc is Extract<AgendaSyncDocument, { resource: "event"; deleted: false }> =>
      doc.resource === "event" && !doc.deleted && doc.id === id,
  );
}

export function useGoogleCalendarStatus() {
  return useQuery({
    queryKey: GOOGLE_STATUS_KEY,
    queryFn: () => api.get<GoogleCalendarStatus>("/google-calendar/status"),
    staleTime: 60_000,
  });
}

export function useConnectGoogleCalendar() {
  const { data: user } = useAuth();
  return useMutation({
    networkMode: "always",
    mutationFn: async (input: string | { source_id: string; return_to?: "settings" }) => {
      const body = typeof input === "string" ? { source_id: input } : input;
      if (isNativeApp()) {
        if (!user?.id) throw new Error("unauthorized");
        // Settings returns are web-only; keep the established native Calendar return.
        const nativeBody = { source_id: body.source_id };
        await beginNativeGoogleCalendar(
          user.id,
          async (native_challenge) =>
            (await api.post<{ url: string }>("/google-calendar/connect", { ...nativeBody, native_challenge })).url,
        );
        return null;
      }
      return api.post<{ url: string }>("/google-calendar/connect", body);
    },
    onSuccess: (result) => {
      if (result) window.location.assign(result.url);
    },
  });
}

export function useSyncGoogleCalendar() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (options?: { background?: boolean }) =>
      api.post<{ pulled: number; pushed: number; deferred?: boolean; sync_failed?: boolean }>(
        "/google-calendar/sync",
        options ?? {},
      ),
    // ["agenda", sourceId] era a chave do hook que morreu — sincronizar com o Google trazia os
    // eventos e a tela continuava a mesma até o F5.
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["agenda-calendars"] }),
    onSettled: () => void qc.invalidateQueries({ queryKey: GOOGLE_STATUS_KEY }),
  });
}

const AUTO_SYNC_AFTER_MS = 5 * 60_000;
const AUTO_SYNC_DEBOUNCE_MS = 15_000;

/**
 * Ponte global da conta conectada. Vive na shell autenticada, então voltar à aba ou ficar no Hoje
 * também traz mudanças do Google; a pessoa não precisa visitar a Agenda para a integração existir.
 */
export function useGoogleCalendarAutoSync(): void {
  const status = useGoogleCalendarStatus();
  const sync = useSyncGoogleCalendar();
  const lastAttempt = useRef(0);

  const attempt = useCallback(() => {
    const current = status.data;
    if (!current?.connected || !current.source_id || current.needs_reconnect || sync.isPending) return;
    const lastSynced = googleCalendarSyncDate(current.last_synced_at)?.getTime() ?? 0;
    const now = Date.now();
    if (now - lastSynced < AUTO_SYNC_AFTER_MS || now - lastAttempt.current < AUTO_SYNC_DEBOUNCE_MS) return;
    lastAttempt.current = now;
    sync.mutate({ background: true });
  }, [status.data, sync.isPending, sync.mutate]);

  useEffect(() => {
    attempt();
    const interval = window.setInterval(attempt, 60_000);
    const onFocus = () => attempt();
    const onVisible = () => {
      if (document.visibilityState === "visible") attempt();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [attempt]);
}

export function useDisconnectGoogleCalendar() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: () => api.del<{ disconnected: true }>("/google-calendar/connection"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: GOOGLE_STATUS_KEY }),
  });
}

/** Ocorrências de TODOS os calendários da pessoa na faixa, numa requisição só. Quem decide o
 *  escopo é o worker (`scope=calendars`), e a autorização é subconsulta dentro da leitura: fonte
 *  que não é minha não volta.
 *
 *  Era uma requisição POR calendário, e ela só podia sair DEPOIS que /sources dissesse os ids —
 *  uma requisição inteira de espera no caminho crítico. Medido em produção (2026-08-12): uma ida
 *  ao D1 custa ~130ms do Brasil, e cada chamada de agenda pagava quatro em fila. Sem depender da
 *  lista, a página dispara a busca junto com /sources em vez de depois dela.
 *
 *  Traz também os calendários OCULTOS: esconder é escolha de vista, e filtrar em memória faz o
 *  botão responder na hora em vez de disparar rede. */
export function useCalendarAgenda(
  sourceIds: string[],
  from: string,
  to: string,
  /** Fuso do dispositivo ativo para projetar esta leitura, sem gravar uma preferência manual.
   * Entra na chave porque muda a RESPOSTA — a mesma faixa lida de Lisboa não é a mesma coisa. */
  viewerTz?: string | null,
) {
  const { runtime, state, userId } = useAgendaConnection();
  const qc = useQueryClient();
  const ids = [...sourceIds].sort();
  const lens = viewerTz ?? null;
  useEffect(() => {
    if (state.ready) void qc.invalidateQueries({ queryKey: ["agenda-calendars"] });
  }, [qc, state.ready, state.revision, userId]);
  return useQuery({
    queryKey: ["agenda-calendars", from, to, lens, userId],
    enabled: Boolean(from && to),
    networkMode: "always",
    queryFn: async () => {
      // Decide pela réplica na hora da busca, depois de ela abrir: o `state.ready` do render
      // ainda é falso no primeiro render e mandava a leitura offline para a API.
      // Com a réplica falhando ao sincronizar (ou sem abrir), ler dela deixava o calendário vazio
      // ou parado numa versão velha — o evento ia para o servidor, aparecia na web e nunca no
      // celular. Online, só confia nela sem erro; sem rede, ela é o que há.
      if (runtime) {
        await runtime.start();
        const local = runtime.snapshot();
        if (local.ready && (!local.error || !navigator.onLine)) {
          try {
            return await (await runtime.store()).occurrences(from, to, lens);
          } catch {
            if (!navigator.onLine) throw new Error("agenda_local_unavailable");
          }
        }
      }
      const response = await api.get<{ occurrences: AgendaOccurrence[] }>(
        `/agenda?scope=calendars&from=${from}&to=${to}${lens ? `&viewer_tz=${encodeURIComponent(lens)}` : ""}`,
      );
      return response.occurrences;
    },
    // O RECORTE MORA AQUI, não em quem chama. A resposta traz todos os calendários (é o que
    // permite pedir sem esperar a lista), mas cada tela mostra os seus: a Agenda esconde os
    // desmarcados, o Hoje ignora os ocultos, os fora do cenário e os que pediram pra não aparecer
    // lá. Filtrar dentro do hook faz o `ids` continuar valendo como escopo — quem chamar sem
    // filtrar não existe. Passar `[]` significa "só quero disparar a busca", como a página faz.
    select: (todas) => (ids.length === 0 ? todas : todas.filter((o) => ids.includes(o.source_id))),
    staleTime: 10_000, // evento que o par criou no calendário de casa
  });
}

// A ÚNICA chave que a agenda lê hoje é ["agenda-calendars", from, to] (useCalendarAgenda). Isto
// aqui invalidava ["agenda", sourceId] e ["agenda-many"] — as duas do hook ANTERIOR, que morreu na
// troca de 2026-08-12 e ficou pra trás. `invalidateQueries` casa por PREFIXO e não reclama de
// chave inexistente: as duas chamadas passavam verdes acertando ZERO query. Era esse o "mexer no
// calendário não dá em nada, tenho que apertar F5". Sem o `sourceId`: a resposta traz todos os
// calendários numa requisição só, então o recorte por fonte não existe mais nesta camada.
function useAgendaInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["agenda-calendars"] });
}

function syncIfConnected(qc: ReturnType<typeof useQueryClient>): void {
  const status = qc.getQueryData<GoogleCalendarStatus>(GOOGLE_STATUS_KEY);
  if (status?.connected && !status.needs_reconnect) {
    void api
      .post("/google-calendar/sync", { background: true })
      .then(() => {
        void qc.invalidateQueries({ queryKey: ["agenda-calendars"] });
        void qc.invalidateQueries({ queryKey: GOOGLE_STATUS_KEY });
      })
      .catch(() => void qc.invalidateQueries({ queryKey: GOOGLE_STATUS_KEY }));
  }
}

export function useCreateEvent() {
  const { data: user } = useAuth();
  const { runtime } = useAgendaConnection();
  const qc = useQueryClient();
  const invalidate = useAgendaInvalidate();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: CreateEvent) => {
      const id = crypto.randomUUID();
      if (
        await writeAgendaIfLocal(runtime, body.source_id, {
          type: "event.create",
          id,
          source_id: body.source_id,
          data: body,
        })
      ) {
        const event = liveEvent(await agendaDocuments(runtime!), id)!.data;
        return { event };
      }
      return api.post<{ event: AgendaEvent }>("/agenda/events", body);
    },
    onSuccess: () => {
      // Se a gravação foi direto ao servidor (réplica sem a fonte), a réplica precisa puxar o evento.
      void invalidate();
      syncIfConnected(qc);
      void runtime?.synchronize();
      const journey = user ? readJourney(user.id) : null;
      if (journey && journey.state !== "completed" && journey.destination === "/calendar") {
        void recordOnboardingJourney(user, { event: "first_action_completed", action_kind: "calendar_event" });
      }
    },
  });
}

export function useUpdateEvent() {
  const { runtime } = useAgendaConnection();
  const qc = useQueryClient();
  const invalidate = useAgendaInvalidate();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ id, ...body }: UpdateEvent & { id: string }) => {
      const current = runtime ? liveEvent(await agendaDocuments(runtime), id) : undefined;
      if (
        current &&
        (await writeAgendaIfLocal(runtime, current.source_id, {
          type: "event.update",
          id,
          source_id: current.source_id,
          data: body,
        }))
      ) {
        return { event: liveEvent(await agendaDocuments(runtime!), id)!.data };
      }
      return api.patch<{ event: AgendaEvent }>(`/agenda/events/${id}`, body);
    },
    onSuccess: () => {
      void invalidate();
      syncIfConnected(qc);
      void runtime?.synchronize();
    },
  });
}

export function useDeleteEvent() {
  const { runtime } = useAgendaConnection();
  const qc = useQueryClient();
  const invalidate = useAgendaInvalidate();
  return useMutation({
    networkMode: "always",
    mutationFn: async (id: string) => {
      const current = runtime ? liveEvent(await agendaDocuments(runtime), id) : undefined;
      if (
        current &&
        (await writeAgendaIfLocal(runtime, current.source_id, {
          type: "event.delete",
          id,
          source_id: current.source_id,
        }))
      )
        return { deleted: true };
      return api.del<{ deleted: boolean }>(`/agenda/events/${id}`);
    },
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ["agenda-calendars"] });
      const prev = qc.getQueriesData<AgendaOccurrence[]>({ queryKey: ["agenda-calendars"] });
      qc.setQueriesData<AgendaOccurrence[]>({ queryKey: ["agenda-calendars"] }, (old) =>
        old ? old.filter((o) => o.event_id !== id) : old,
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      ctx?.prev.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSuccess: () => {
      syncIfConnected(qc);
      void runtime?.synchronize();
    },
    onSettled: () => {
      void invalidate();
    },
  });
}

export function useCreateException() {
  const { runtime } = useAgendaConnection();
  const invalidate = useAgendaInvalidate();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: CreateException) => {
      const documents = runtime ? await agendaDocuments(runtime) : [];
      const series = liveEvent(documents, body.series_id);
      if (series) {
        const existing = documents.find(
          (doc) =>
            doc.resource === "exception" &&
            !doc.deleted &&
            doc.data.series_id === body.series_id &&
            doc.data.original_date === body.original_date,
        );
        const id = existing?.id ?? crypto.randomUUID();
        if (
          await writeAgendaIfLocal(runtime, series.source_id, {
            type: "exception.upsert",
            id,
            source_id: series.source_id,
            data: body,
          })
        )
          return { ok: true as const };
      }
      return api.post<{ ok: true }>("/agenda/exceptions", body);
    },
    onSuccess: () => invalidate(),
  });
}

/** Remove uma exceção (desfaz um "cancelar/modificar só este dia" — a ocorrência volta à série). */
export function useDeleteException() {
  const { runtime } = useAgendaConnection();
  const invalidate = useAgendaInvalidate();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ series_id, original_date }: { series_id: string; original_date: string }) => {
      const documents = runtime ? await agendaDocuments(runtime) : [];
      const existing = documents.find(
        (doc) =>
          doc.resource === "exception" &&
          !doc.deleted &&
          doc.data.series_id === series_id &&
          doc.data.original_date === original_date,
      );
      if (
        existing &&
        (await writeAgendaIfLocal(runtime, existing.source_id, {
          type: "exception.delete",
          id: existing.id,
          source_id: existing.source_id,
          data: { series_id, original_date },
        }))
      )
        return { deleted: true };
      return api.del<{ deleted: boolean }>(
        `/agenda/exceptions?series_id=${encodeURIComponent(series_id)}&original_date=${encodeURIComponent(original_date)}`,
      );
    },
    onSuccess: () => invalidate(),
  });
}

export function usePreviewAgendaIcs(sourceId: string) {
  return useMutation({
    mutationFn: (content: string) =>
      api.post<IcsPreviewResponse>("/agenda/ics/preview", { source_id: sourceId, content }),
  });
}

/**
 * Busca o calendário pelo link público e já devolve o preview — o mesmo do arquivo, com o
 * `content` junto para o import reler. O crivo do endereço roda TAMBÉM aqui, antes da rede:
 * quem colou o link errado descobre na hora, sem esperar uma ida ao servidor.
 */
export function useFetchAgendaIcs(sourceId: string) {
  return useMutation({
    mutationFn: (url: string) => {
      const link = normalizeCalendarLink(url);
      if (!link.ok) return Promise.reject(new ApiError(400, `link_${link.error}`));
      return api.post<IcsPreviewResponse & { content: string }>("/agenda/ics/fetch", {
        source_id: sourceId,
        url: link.url,
      });
    },
  });
}

export function useImportAgendaIcs(sourceId: string) {
  const invalidate = useAgendaInvalidate();
  return useMutation({
    mutationFn: ({
      content,
      selectedIds,
      conflictStrategy,
    }: {
      content: string;
      selectedIds: string[];
      conflictStrategy: "skip" | "keep_both";
    }) =>
      api.post<{
        imported: number;
        skipped_duplicates: number;
        skipped_conflicts: number;
        skipped_unsupported: number;
      }>("/agenda/ics/import", {
        source_id: sourceId,
        content,
        selected_ids: selectedIds,
        conflict_strategy: conflictStrategy,
      }),
    onSuccess: invalidate,
  });
}

export async function exportAgendaIcs(
  sourceId: string,
  options: { scope: "all" } | { scope: "range"; from: string; to: string } | { scope: "selected"; event_ids: string[] },
): Promise<string> {
  return api.postText("/agenda/ics/export", { source_id: sourceId, ...options });
}

// --- Calendários assinados por link iCal (#75) ---

export interface CalendarSubscriptionStatus {
  source_id: string;
  url_label: string;
  last_success_at: string | null;
  last_fetched_at: string | null;
  last_error: string | null;
  unsupported_count: number;
  truncated: boolean;
  refresh_minutes: number;
}
type CalendarSubscriptionList = {
  subscriptions: CalendarSubscriptionStatus[];
  limit: number;
  premium: boolean;
  configured: boolean;
};
const SUBSCRIPTIONS_KEY = ["calendar-subscriptions"] as const;

export function useCalendarSubscriptions() {
  return useQuery({
    queryKey: SUBSCRIPTIONS_KEY,
    queryFn: () => api.get<CalendarSubscriptionList>("/calendar-subscriptions"),
    staleTime: 60_000,
  });
}

/** Ids dos calendários assinados: somente leitura na interface (o servidor também recusa). */
export function useSubscribedCalendarIds(): Set<string> {
  const { data } = useCalendarSubscriptions();
  return useMemo(() => new Set((data?.subscriptions ?? []).map((row) => row.source_id)), [data]);
}

/** O servidor gravou os eventos da assinatura: a réplica local puxa agora, sem esperar o foco. */
function usePullAgendaNow() {
  const { data: user } = useAuth();
  return () => {
    if (user) void agendaRuntime(user).synchronize();
  };
}

export function useSubscribeCalendar() {
  const qc = useQueryClient();
  const invalidate = useAgendaInvalidate();
  const pull = usePullAgendaNow();
  return useMutation({
    mutationFn: (url: string) => {
      const link = normalizeCalendarLink(url);
      if (!link.ok) return Promise.reject(new ApiError(400, `link_${link.error}`));
      return api.post<{ ok: true; source_id: string; title: string }>("/calendar-subscriptions", { url: link.url });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SUBSCRIPTIONS_KEY });
      void qc.invalidateQueries({ queryKey: ["sources"] });
      invalidate();
      pull();
    },
  });
}

export function useRefreshCalendarSubscription() {
  const qc = useQueryClient();
  const invalidate = useAgendaInvalidate();
  const pull = usePullAgendaNow();
  return useMutation({
    mutationFn: (sourceId: string) =>
      api.post<CalendarSubscriptionList & { ok: boolean; error?: string }>(
        `/calendar-subscriptions/${sourceId}/refresh`,
        {},
      ),
    onSuccess: (data) => {
      qc.setQueryData(SUBSCRIPTIONS_KEY, data);
      invalidate();
      pull();
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: SUBSCRIPTIONS_KEY }),
  });
}

// --- Links de assinatura dos calendários do eutimea (#75) ---

export interface CalendarFeed {
  id: string;
  scope: "all" | "source";
  source_id: string | null;
  source_ids: string[];
  hide_details: boolean;
  created_at: string;
  last_accessed_on: string | null;
}
const FEEDS_KEY = ["calendar-feeds"] as const;

export function useCalendarFeeds() {
  return useQuery({ queryKey: FEEDS_KEY, queryFn: () => api.get<{ feeds: CalendarFeed[] }>("/calendar-feeds") });
}

/** Criar e gerar novo link devolvem o endereço UMA vez; o servidor só guarda o hash. */
export function useCalendarFeedMutations() {
  const qc = useQueryClient();
  const settle = () => void qc.invalidateQueries({ queryKey: FEEDS_KEY });
  return {
    create: useMutation({
      mutationFn: (
        body:
          | { scope: "all"; source_ids: string[]; hide_details: boolean }
          | { scope: "source"; source_id: string; hide_details: boolean },
      ) => api.post<{ id: string; url: string }>("/calendar-feeds", body),
      onSettled: settle,
    }),
    update: useMutation({
      mutationFn: ({ id, ...body }: { id: string; hide_details?: boolean; source_ids?: string[] }) =>
        api.patch<{ feeds: CalendarFeed[] }>(`/calendar-feeds/${id}`, body),
      onSettled: settle,
    }),
    rotate: useMutation({
      mutationFn: (id: string) => api.post<{ id: string; url: string }>(`/calendar-feeds/${id}/rotate`, {}),
      onSettled: settle,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api.del(`/calendar-feeds/${id}`),
      onSettled: settle,
    }),
  };
}

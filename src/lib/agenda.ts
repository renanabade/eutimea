// src/lib/agenda.ts: calendar (agenda_events) via TanStack Query. Occurrences are expanded on the server from the
// recurrence (CONTRACTS §7).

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
    // ["agenda", sourceId] was the key of the hook that died: syncing with Google brought the events and the screen
    // stayed the same until F5.
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["agenda-calendars"] }),
    onSettled: () => void qc.invalidateQueries({ queryKey: GOOGLE_STATUS_KEY }),
  });
}

const AUTO_SYNC_AFTER_MS = 5 * 60_000;
const AUTO_SYNC_DEBOUNCE_MS = 15_000;

/**
 * Global bridge of the connected account. Lives in the authenticated shell, so returning to the tab or staying on
 * Today also brings Google changes; the person does not need to visit the Calendar for the integration to exist.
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

/**
 * Occurrences from ALL of the person's calendars in the range, in a single request. The worker decides the scope
 * (`scope=calendars`), and authorization is a subquery inside the read: a source that is not mine does not come
 * back.
 *
 * It used to be one request PER calendar, and it could only go out AFTER /sources said the ids: a whole request of
 * waiting on the critical path. Measured in production (2026-08-12): a round trip to D1 costs ~130ms from Brazil,
 * and each calendar call paid four in line. Without depending on the list, the page fires the fetch along with
 * /sources instead of after it.
 *
 * It also brings HIDDEN calendars: hiding is a view choice, and filtering in memory makes the button respond
 * immediately instead of firing network.
 */
export function useCalendarAgenda(
  sourceIds: string[],
  from: string,
  to: string,
  /**
   * Active device time zone to project this read, without saving a manual preference. It goes into the key because
   * it changes the RESPONSE: the same range read from Lisbon is not the same thing.
   */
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
      // Decides by the replica at fetch time, after it opens: the render's `state.ready` is still false on the
      // first render and sent the offline read to the API. With the replica failing to sync (or not opening),
      // reading from it left the calendar empty or stuck on an old version: the event went to the server, appeared
      // on the web and never on the phone. Online, only trusts it without error; without network, it is what there
      // is.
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
    // THE FILTERING LIVES HERE, not in the caller. The response carries all calendars (that is what allows asking
    // without waiting for the list), but each screen shows its own: the Calendar hides the unchecked ones, Today
    // ignores hidden ones, those outside the scenario and those that asked not to appear there. Filtering inside
    // the hook keeps `ids` valid as scope: nobody calls without filtering. Passing `[]` means "I only want to fire
    // the fetch", as the page does.
    select: (todas) => (ids.length === 0 ? todas : todas.filter((o) => ids.includes(o.source_id))),
    staleTime: 10_000, // event the peer created in the shared Home calendar
  });
}

// The ONLY key the calendar reads today is ["agenda-calendars", from, to] (useCalendarAgenda). This used to
// invalidate ["agenda", sourceId] and ["agenda-many"], both from the PREVIOUS hook, which died in the 2026-08-12
// switch and was left behind. `invalidateQueries` matches by PREFIX and does not complain about a nonexistent key:
// both calls passed green while hitting ZERO queries. That was the "changing the calendar does nothing, I have to
// press F5". Without `sourceId`: the response carries all calendars in a single request, so the per-source
// filtering no longer exists at this layer.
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
      // If the write went straight to the server (replica without the source), the replica needs to pull the event.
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

/** Removes an exception (undoes a "cancel/modify only this day": the occurrence returns to the series). */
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
 * Fetches the calendar by the public link and already returns the preview: the same as for a file, with the
 * `content` along for the import to reread. The address check ALSO runs here, before the network: whoever pasted
 * the wrong link finds out immediately, without waiting for a server round trip.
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

// --- Calendars subscribed by iCal link (#75) ---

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

/** Ids of subscribed calendars: read-only in the interface (the server also refuses). */
export function useSubscribedCalendarIds(): Set<string> {
  const { data } = useCalendarSubscriptions();
  return useMemo(() => new Set((data?.subscriptions ?? []).map((row) => row.source_id)), [data]);
}

/** The server saved the subscription's events: the local replica pulls now, without waiting for focus. */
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

// --- Subscription links of eutimea calendars (#75) ---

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

/** Creating and generating a new link return the address ONCE; the server stores only the hash. */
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

import { firstActionWritten } from "./firstAction";
import type { User } from "@shared/types";
// src/lib/writing.ts: "Writing": folder→page tree (note_pages) via TanStack Query.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { NotePage } from "@shared/types";
import type { CreateNotePage, UpdateNotePage } from "@shared/schemas";
import { api } from "./api";
import { useAuth } from "./auth";
import { sessionEpoch } from "./sessionEpoch";
import { WritingLocalError } from "@/features/writing/local/store";
import { writingRuntime, type WritingConnection, type WritingContentEditor } from "@/features/writing/local/runtime";

const EMPTY_WRITING_CONNECTION: WritingConnection = {
  ready: false,
  pending: 0,
  blocked: 0,
  syncing: false,
  online: false,
  revision: 0,
  error: null,
};
const emptyWritingSnapshot = () => EMPTY_WRITING_CONNECTION;
const emptyWritingSubscribe = () => () => {};
export function useWritingConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? writingRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(
    runtime?.subscribe ?? emptyWritingSubscribe,
    runtime?.snapshot ?? emptyWritingSnapshot,
  );
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}

/** Decide replica vs. HTTP when the work runs, after the replica had its chance to open. The
 *  render-time `state.ready` is false on the first render, which sent offline reads and creates
 *  to HTTP, where they failed even with a ready replica on the device. */
async function replicaReady(runtime: ReturnType<typeof writingRuntime> | null) {
  if (!runtime) return false;
  await runtime.start().catch(() => {});
  return runtime.snapshot().ready;
}

// select at module level, never inline: a stable identity is what lets the page list be memoizable (the search
// index depends on it to avoid rebuilding on every render).
const pickPages = (d: { pages: NotePage[] }) => d.pages;

// While an editor is open, the tree does NOT revalidate on focus: it comes with the bodies, and a GET that leaves
// before the autosave PATCH (700ms) and arrives after it returns the OLD text to the cache. The screen does not
// flicker right away (the body is local state), but whoever leaves the page and returns reads what they had already
// rewritten. A symmetric counter (not a boolean) because StrictMode mounts/unmounts twice.
let editoresAbertos = 0;
export function marcarEditorAberto(aberto: boolean): void {
  editoresAbertos += aberto ? 1 : -1;
}

export function useNotePages() {
  const { runtime, state, userId } = useWritingConnection();
  const qc = useQueryClient();
  useEffect(() => {
    if (state.ready) void qc.invalidateQueries({ queryKey: ["note_pages"] });
  }, [qc, state.ready, state.revision, userId]);
  return useQuery({
    queryKey: ["note_pages"],
    queryFn: async () =>
      runtime && (await replicaReady(runtime))
        ? { pages: await (await runtime.store()).pages() }
        : api.get<{ pages: NotePage[] }>("/writing"),
    networkMode: "always",
    select: pickPages,
    // the tree comes whole (with the bodies): not worth refetching on every screen mount
    staleTime: 30_000,
    refetchOnWindowFocus: () => editoresAbertos === 0,
  });
}

export function useCreateNotePage() {
  const qc = useQueryClient();
  const { runtime } = useWritingConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: CreateNotePage) => {
      if (runtime && (await replicaReady(runtime))) {
        const id = crypto.randomUUID();
        await runtime.write({ type: "page.create", id, data: body });
        const page = (await (await runtime.store()).pages()).find((entry) => entry.id === id)!;
        return { page };
      }
      const created = await api.post<{ page: NotePage }>("/writing", body);
      // The first sync may have read the server just before this page existed, and from then on the tree comes from
      // the replica: without this pull the new page left the screen until the next sync. A sync in flight does not
      // count, so a second one follows it.
      if (runtime) {
        const inFlight = runtime.snapshot().syncing;
        await runtime.synchronize();
        if (inFlight) await runtime.synchronize();
      }
      return created;
    },
    onSuccess: ({ page }) => {
      qc.setQueryData<{ pages: NotePage[] }>(["note_pages"], (old) =>
        old ? { pages: [...old.pages.filter((current) => current.id !== page.id), page] } : old,
      );
      return qc.invalidateQueries({ queryKey: ["note_pages"] });
    },
  });
}

type ContentWaiter = { resolve(page: NotePage): void; reject(error: unknown): void };

/** Content has a local durability contract once the replica is ready. Before that (first
 *  sync on this device, or no IndexedDB) the page list itself comes from HTTP and the local
 *  store cannot update it, so content falls back to the debounced HTTP PATCH it always had.
 *  Both paths share one chain: a local checkpoint never starts while a PATCH is in flight. */
export function useNoteContentCheckpoint(id: string) {
  const qc = useQueryClient();
  const { runtime, state } = useWritingConnection();
  const epochAtMount = useRef(sessionEpoch()).current;
  const isCurrent = () =>
    epochAtMount === sessionEpoch() && !!runtime && qc.getQueryData<User>(["auth", "me"])?.id === runtime.user.id;
  const current = useRef<{ runtime: NonNullable<typeof runtime>; editor: WritingContentEditor } | null>(null);
  const http = useRef<{
    chain: Promise<unknown>;
    timer?: ReturnType<typeof setTimeout>;
    data?: { title: string; body: string };
    waiters: ContentWaiter[];
  }>({ chain: Promise.resolve(), waiters: [] });
  const sendHttp = () => {
    const h = http.current;
    if (h.timer !== undefined) clearTimeout(h.timer);
    h.timer = undefined;
    if (!h.data) return;
    const data = h.data,
      waiters = h.waiters.splice(0);
    h.data = undefined;
    h.chain = h.chain
      .catch(() => {})
      .then(() => api.patch<{ page: NotePage }>(`/writing/${id}`, data, { keepalive: true }))
      .then(
        ({ page }) => {
          if (page.body.trim() || page.title.trim()) firstActionWritten(qc.getQueryData<User>(["auth", "me"]), "note");
          qc.setQueryData<{ pages: NotePage[] }>(["note_pages"], (old) =>
            old
              ? { pages: old.pages.map((previous) => (previous.id === id ? { ...previous, ...page } : previous)) }
              : old,
          );
          waiters.forEach((waiter) => waiter.resolve(page));
        },
        (error) => {
          waiters.forEach((waiter) => waiter.reject(error));
        },
      );
  };
  const sendHttpRef = useRef(sendHttp);
  sendHttpRef.current = sendHttp;
  useEffect(
    () => () => {
      const session = current.current;
      if (session?.runtime === runtime) {
        session.editor.release();
        current.current = null;
      }
    },
    [runtime, id],
  );
  useEffect(
    () => () => {
      sendHttpRef.current();
    },
    [id],
  );
  return {
    isCurrent,
    checkpoint: async (data: { title: string; body: string }) => {
      if (!runtime) throw new WritingLocalError("initial_sync_required");
      if (!state.ready) {
        return new Promise<NotePage>((resolve, reject) => {
          const h = http.current;
          h.data = { ...data };
          h.waiters.push({ resolve, reject });
          if (h.timer !== undefined) clearTimeout(h.timer);
          h.timer = setTimeout(sendHttp, 700);
        });
      }
      sendHttp();
      await http.current.chain.catch(() => {});
      const epoch = sessionEpoch();
      if (!current.current || current.current.runtime !== runtime) {
        current.current?.editor.release();
        current.current = { runtime, editor: runtime.createContentEditor(id) };
      }
      const page = await current.current.editor.checkpoint(data);
      if (epoch !== sessionEpoch() || qc.getQueryData<User>(["auth", "me"])?.id !== runtime.user.id)
        throw new WritingLocalError("closed");
      if (page.body.trim() || page.title.trim()) firstActionWritten(runtime.user, "note");
      qc.setQueryData<{ pages: NotePage[] }>(["note_pages"], (old) =>
        old
          ? {
              pages: old.pages.map((previous) => (previous.id === id ? { ...previous, ...page } : previous)),
            }
          : old,
      );
      return page;
    },
    flush: () => {
      sendHttp();
      void current.current?.editor.flush().catch(() => {});
    },
  };
}

export function useUpdateNotePage() {
  const qc = useQueryClient();
  const { runtime } = useWritingConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ id, ...body }: UpdateNotePage & { id: string }) => {
      if (
        runtime &&
        (await replicaReady(runtime)) &&
        (await (await runtime.store()).pages()).some((page) => page.id === id)
      ) {
        await runtime.write({ type: "page.update", id, data: body });
        return { page: (await (await runtime.store()).pages()).find((page) => page.id === id)! };
      }
      return api.patch<{ page: NotePage }>(`/writing/${id}`, body);
    },
    onSuccess: (res, vars) => {
      if (vars.body?.trim() || vars.title?.trim()) firstActionWritten(qc.getQueryData<User>(["auth", "me"]), "note");
      // The PATCH returns the updated row: it patches THE NODE in the cache instead of invalidating the tree
      // (CONTRACTS §10: targeted invalidation, never global re-sync). Previously, every 700ms of autosave refetched
      // the WHOLE GET /writing, with the body of every page.
      qc.setQueryData<{ pages: NotePage[] }>(["note_pages"], (old) =>
        old ? { pages: old.pages.map((p) => (p.id === res.page.id ? { ...p, ...res.page } : p)) } : old,
      );
      // moving/reordering changes the tree STRUCTURE: then revalidating is worth it.
      if (vars.parent_id !== undefined || vars.position !== undefined) {
        void qc.invalidateQueries({ queryKey: ["note_pages"] });
      }
    },
  });
}

/**
 * IDs of the node and all descendants (deletion cascades on the server; the optimistic cut must follow, otherwise
 * the children stay in the tree until the invalidate arrives).
 */
function withDescendants(pages: NotePage[], id: string): Set<string> {
  const drop = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const page of pages) {
      if (page.parent_id && drop.has(page.parent_id) && !drop.has(page.id)) {
        drop.add(page.id);
        grew = true;
      }
    }
  }
  return drop;
}

export function useDeleteNotePage() {
  const qc = useQueryClient();
  const { runtime } = useWritingConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (id: string) => {
      if (
        runtime &&
        (await replicaReady(runtime)) &&
        (await (await runtime.store()).pages()).some((page) => page.id === id)
      ) {
        await runtime.write({ type: "page.delete", id });
        return { deleted: true };
      }
      return api.del<{ deleted: boolean }>(`/writing/${id}`);
    },
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ["note_pages"] });
      const prev = qc.getQueryData<{ pages: NotePage[] }>(["note_pages"]);
      qc.setQueryData<{ pages: NotePage[] }>(["note_pages"], (old) => {
        if (!old) return old;
        const drop = withDescendants(old.pages, id);
        return { pages: old.pages.filter((page) => !drop.has(page.id)) };
      });
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["note_pages"], ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["note_pages"] }),
  });
}

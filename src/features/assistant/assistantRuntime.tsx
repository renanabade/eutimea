import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { api } from "@/lib/api";
import {
  AssistantStreamCancelledError,
  dispatchAssistantMutationConfirmed,
  streamAssistantChat,
  type AssistantChatBody,
  type AssistantChatResult,
  type AssistantProgress,
} from "@/lib/assistant";
import { detectBrowserTimeZone } from "@/lib/region";
import { useUIStore } from "@/lib/store";

/** 402: the Free quota ran out. It is not a failure: the screen shows the limit from the status. */
const isQuotaExceeded = (error: unknown) => error instanceof Error && "status" in error && error.status === 402;

export type Conversation = { id: string; title: string; updated_at: string };
export type ConversationMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  state: string;
  request_id?: string;
  result?: AssistantChatResult & { receipt?: { succeeded: number } };
};
type Pending = {
  conversationId: string | null;
  requestId: string;
  phase: AssistantProgress;
  text: string;
  startedAt: number;
};
type RuntimeState = {
  activeId: string | null;
  conversations: Conversation[];
  nextCursor: string | null;
  drafts: Record<string, string>;
  messages: Record<string, ConversationMessage[]>;
  older: Record<string, number | null>;
  pending: Pending | null;
  loading: boolean;
  error: boolean;
  retry: AssistantChatBody | null;
};
const empty = (): RuntimeState => ({
  activeId: null,
  conversations: [],
  nextCursor: null,
  drafts: {},
  messages: {},
  older: {},
  pending: null,
  loading: false,
  error: false,
  retry: null,
});

/**
 * Memory of the authenticated session. The transport belongs to this object, never to the panel that reads it. No
 * text is saved in localStorage; signing out discards the memory and aborts the transport.
 */
export function createAssistantRuntime(ownerId: string) {
  let state = empty();
  let disposed = false;
  let request: AbortController | null = null;
  let poll: ReturnType<typeof setTimeout> | undefined;
  // conversations already loaded and requests whose change already reloaded the data
  const known = new Set<string>();
  const confirmed = new Set<string>();
  const listeners = new Set<() => void>();
  const update = (patch: Partial<RuntimeState>) => {
    if (!disposed) {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    }
  };
  const refreshList = async (more = false) => {
    if (!ownerId || disposed) return;
    try {
      const page = await api.get<{ conversations: Conversation[]; next_cursor: string | null }>(
        `/assistant/conversations${more && state.nextCursor ? `?cursor=${encodeURIComponent(state.nextCursor)}` : ""}`,
      );
      update({
        conversations: more
          ? [
              ...state.conversations,
              ...page.conversations.filter((c) => !state.conversations.some((old) => old.id === c.id)),
            ]
          : page.conversations,
        nextCursor: page.next_cursor,
        error: state.retry?.conversation_id === state.activeId,
      });
    } catch {
      update({ error: true });
    }
  };
  const load = async (id: string, older = false) => {
    if (!ownerId || disposed || state.pending?.conversationId === id) return;
    const before = older ? state.older[id] : null;
    try {
      const page = await api.get<{
        conversation: Conversation;
        messages: ConversationMessage[];
        next_before: number | null;
      }>(`/assistant/conversations/${id}${before ? `?before=${before}` : ""}`);
      if (disposed || state.pending?.conversationId === id) return;
      update({
        messages: {
          ...state.messages,
          [id]: older ? [...page.messages, ...(state.messages[id] ?? [])] : page.messages,
        },
        older: { ...state.older, [id]: page.next_before },
        error: state.retry?.conversation_id === state.activeId,
      });
      // Only a change this session had not yet seen reloads the app data. Reopening the conversation on every reply
      // repeated all the old ones and reloaded the whole app per message.
      const firstLook = !known.has(id);
      known.add(id);
      for (const message of page.messages) {
        const key = message.request_id ?? message.id;
        if (
          !(message.result?.mutation_confirmed || (message.result?.receipt?.succeeded ?? 0) > 0) ||
          confirmed.has(key)
        )
          continue;
        confirmed.add(key);
        if (!firstLook) dispatchAssistantMutationConfirmed(undefined, message.request_id);
      }
      if (page.messages.some((m) => m.state === "pending") && state.activeId === id) {
        clearTimeout(poll);
        poll = setTimeout(() => {
          void load(id);
        }, 2_000);
      }
    } catch {
      update({ error: true });
    }
  };
  const select = async (id: string) => {
    clearTimeout(poll);
    update({ activeId: id, loading: true, error: false });
    await load(id);
    update({ loading: false });
  };
  const setDraft = (text: string) => update({ drafts: { ...state.drafts, [state.activeId ?? "new"]: text } });
  const run = async (body: AssistantChatBody, controller: AbortController) => {
    const id = body.conversation_id!;
    try {
      const result = await streamAssistantChat(body, {
        signal: controller.signal,
        onEvent: (event) => {
          if (!state.pending || disposed) return;
          if (event.type === "phase") update({ pending: { ...state.pending, phase: event.phase } });
          if (event.type === "delta") update({ pending: { ...state.pending, text: state.pending.text + event.text } });
        },
      });
      if (disposed) return;
      update({ retry: null });
      if (result.mutation_confirmed || (result.receipt?.succeeded ?? 0) > 0) {
        confirmed.add(body.request_id);
        dispatchAssistantMutationConfirmed(undefined, body.request_id);
      }
      if (result.state === "pending") {
        await load(id);
      } else if (result.state === "interrupted" || result.state === "failed") {
        await load(id);
      } else
        update({
          messages: {
            ...state.messages,
            [id]: [
              ...(state.messages[id] ?? []).filter((m) => m.role !== "assistant" || m.request_id !== body.request_id),
              {
                id: `answer-${body.request_id}`,
                request_id: body.request_id,
                role: "assistant",
                content: result.message,
                state: "completed",
                result,
              },
            ],
          },
          retry: null,
        });
    } catch (error) {
      if (!disposed) {
        if (error instanceof AssistantStreamCancelledError && (error.receipt?.succeeded ?? 0) > 0) {
          confirmed.add(body.request_id);
          dispatchAssistantMutationConfirmed(undefined, body.request_id);
        }
        // Monthly quota exhausted: nothing was saved. The text goes back to the field and the screen shows the
        // limit.
        const quota = isQuotaExceeded(error);
        update({
          error: !(error instanceof AssistantStreamCancelledError) && !quota,
          retry: error instanceof AssistantStreamCancelledError || quota ? null : body,
          ...(quota ? { drafts: { ...state.drafts, [id]: state.drafts[id] || body.message } } : {}),
        });
        await load(id);
      }
    } finally {
      if (!disposed) {
        request = null;
        update({ pending: null });
        useUIStore.getState().setAssistantWorking(false);
        await load(id);
        await refreshList();
      }
    }
  };
  const send = async (locale: string, supplied?: string) => {
    const message = (supplied ?? state.drafts[state.activeId ?? "new"] ?? "").trim();
    if (!message || state.pending || disposed) return;
    const requestId = crypto.randomUUID();
    const originalId = state.activeId;
    const controller = new AbortController();
    request = controller;
    update({
      drafts: { ...state.drafts, [originalId ?? "new"]: "" },
      pending: { conversationId: originalId, requestId, phase: "thinking", text: "", startedAt: Date.now() },
      error: false,
      retry: null,
    });
    useUIStore.getState().setAssistantWorking(true);
    let id = originalId;
    try {
      if (!id) {
        const created = await api.post<{ conversation: Conversation }>("/assistant/conversations", {});
        if (disposed) return;
        id = created.conversation.id;
        update({
          drafts: { ...state.drafts, [id]: state.drafts.new ?? "", new: "" },
          activeId: state.activeId === originalId ? id : state.activeId,
          conversations: [created.conversation, ...state.conversations],
        });
      }
      if (disposed) return;
      if (controller.signal.aborted) {
        update({ pending: null, drafts: { ...state.drafts, [id]: state.drafts[id] || message } });
        request = null;
        useUIStore.getState().setAssistantWorking(false);
        return;
      }
      update({
        pending: { ...state.pending!, conversationId: id },
        messages: {
          ...state.messages,
          [id]: [
            ...(state.messages[id] ?? []),
            { id: `user-${requestId}`, request_id: requestId, role: "user", content: message, state: "pending" },
          ],
        },
      });
      await run(
        {
          conversation_id: id,
          request_id: requestId,
          message,
          history: [],
          locale,
          viewer_tz: detectBrowserTimeZone(),
        },
        controller,
      );
    } catch (error) {
      update({
        drafts: { ...state.drafts, [originalId ?? "new"]: state.drafts[originalId ?? "new"] || message },
        pending: null,
        error: !isQuotaExceeded(error),
      });
      request = null;
      useUIStore.getState().setAssistantWorking(false);
    }
  };
  return {
    ownerId,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setDraft,
    refreshList,
    load,
    select,
    send,
    newConversation: () => {
      clearTimeout(poll);
      update({ activeId: null, error: false });
    },
    retry: async () => {
      const body = state.retry;
      if (!body || state.pending || body.conversation_id !== state.activeId) return;
      const controller = new AbortController();
      request = controller;
      update({
        pending: {
          conversationId: body.conversation_id!,
          requestId: body.request_id,
          phase: "thinking",
          text: "",
          startedAt: Date.now(),
        },
        error: false,
      });
      useUIStore.getState().setAssistantWorking(true);
      await run(body, controller);
    },
    stop: async () => {
      const pending = state.pending;
      if (pending && !pending.conversationId) {
        request?.abort();
        return;
      }
      const remote = (state.messages[state.activeId ?? ""] ?? []).find(
        (m) => m.state === "pending" && m.role === "assistant",
      );
      const id = pending?.conversationId ?? state.activeId;
      const requestId = pending?.requestId ?? remote?.request_id;
      if (!id || !requestId) return;
      try {
        await api.post(`/assistant/conversations/${id}/requests/${requestId}/stop`, {});
      } catch {
        update({ error: true });
      }
    },
    rename: async (id: string, title: string) => {
      try {
        await api.patch(`/assistant/conversations/${id}`, { title });
        await refreshList();
      } catch {
        update({ error: true });
        throw new Error("rename_failed");
      }
    },
    remove: async (id: string) => {
      try {
        await api.del(`/assistant/conversations/${id}`);
        const drafts = { ...state.drafts };
        const messages = { ...state.messages };
        delete drafts[id];
        delete messages[id];
        update({
          activeId: state.activeId === id ? null : state.activeId,
          drafts,
          messages,
          conversations: state.conversations.filter((c) => c.id !== id),
        });
      } catch {
        update({ error: true });
        throw new Error("delete_failed");
      }
    },
    dispose: () => {
      request?.abort();
      clearTimeout(poll);
      disposed = true;
      state = empty();
      listeners.clear();
      useUIStore.getState().setAssistantWorking(false);
    },
  };
}
export type AssistantRuntime = ReturnType<typeof createAssistantRuntime>;
const fallback = createAssistantRuntime("");
export const AssistantRuntimeContext = createContext<AssistantRuntime>(fallback);
export function AssistantRuntimeProvider({ ownerId, children }: { ownerId: string; children: ReactNode }) {
  const runtime = useMemo(() => createAssistantRuntime(ownerId), [ownerId]);
  const mounted = useRef<AssistantRuntime | null>(null);
  useEffect(() => {
    mounted.current = runtime;
    const refresh = () => {
      void runtime.refreshList();
      const id = runtime.getSnapshot().activeId;
      if (id) void runtime.load(id);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      mounted.current = null;
      // StrictMode rehearses cleanup/setup in the same commit; only a real exit ends the session.
      queueMicrotask(() => {
        if (mounted.current !== runtime) runtime.dispose();
      });
    };
  }, [runtime]);
  return <AssistantRuntimeContext.Provider value={runtime}>{children}</AssistantRuntimeContext.Provider>;
}
export function useAssistantRuntime() {
  const runtime = useContext(AssistantRuntimeContext);
  const state = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);
  return { runtime, state };
}

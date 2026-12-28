// AssistantRunWatcher: follows the Assistant's runs with the panel closed. A long task continues on the server; the
// person can leave the panel and use the app. When something finishes or starts waiting for them, a discreet notice
// with "View" appears, plus a dot on the Assistant icon. Reads the same query cache as the panel
// (["assistant-runs", owner, conversation]).

import { useEffect, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { dispatchAssistantMutationConfirmed } from "@/lib/assistant";
import { useUIStore } from "@/lib/store";
import type { AssistantRun } from "@shared/assistant";
import { useAssistantRuntime } from "./assistantRuntime";
import styles from "./assistantRunWatcher.module.css";

const isActive = (run?: AssistantRun) => run?.status === "queued" || run?.status === "running";
type Notice = { conversationId: string; kind: "done" | "confirm" | "question" | "paused" };

export function AssistantRunWatcher() {
  const { t } = useTranslation();
  const { runtime, state } = useAssistantRuntime();
  const watch = useUIStore((s) => s.assistantWatch);
  const overlayOpen = useUIStore((s) => s.assistantOpen);
  // The full Assistant page also counts as "looking at the conversation".
  const onPage = useRouterState({ select: (s) => s.location.pathname.startsWith("/assistant") });
  const open = overlayOpen || onPage;
  const [notice, setNotice] = useState<Notice | null>(null);
  // What was already in the list (from before reloading the tab) was in progress when it entered it.
  const seenActive = useRef(new Set<string>(useUIStore.getState().assistantWatch));
  // When each conversation started being followed. On send, the cache still shows the previous run (already
  // finished); only what was fetched after this moment counts.
  const since = useRef(new Map<string, number>());
  const queries = useQueries({
    queries: watch.map((id) => ({
      queryKey: ["assistant-runs", runtime.ownerId, id],
      queryFn: () => api.get<{ runs: AssistantRun[] }>("/assistant/runs?conversation_id=" + id),
      refetchInterval: (q: { state: { data?: { runs: AssistantRun[] } } }) =>
        q.state.data?.runs.some(isActive) ? 3000 : false,
    })),
  });
  const latest = queries.map((q) => q.data?.runs[0]);
  const signature = queries
    .map((q) => {
      const run = q.data?.runs[0];
      return (run ? run.id + run.status + run.revision : "") + ":" + q.dataUpdatedAt;
    })
    .join("|");

  useEffect(() => {
    const store = useUIStore.getState();
    watch.forEach((id, index) => {
      const query = queries[index];
      if (!since.current.has(id)) since.current.set(id, Date.now());
      if (!query || query.isPending || query.dataUpdatedAt < since.current.get(id)!) return;
      const run = latest[index];
      if (isActive(run)) {
        seenActive.current.add(id);
        return;
      }
      const finished = seenActive.current.has(id);
      seenActive.current.delete(id);
      since.current.delete(id);
      store.unwatchAssistantConversation(id);
      if (!finished || !run) return;
      // Changes made while the panel was closed still refresh the app, once for the whole run.
      if (run.effects.length) dispatchAssistantMutationConfirmed(undefined, run.effects[0].id);
      // Whoever is looking at the conversation itself already sees the result there.
      if (
        (store.assistantOpen || window.location.pathname.startsWith("/assistant")) &&
        runtime.getSnapshot().activeId === id
      )
        return;
      const kind: Notice["kind"] =
        run.status === "completed"
          ? "done"
          : run.status === "waiting"
            ? run.confirmation
              ? "confirm"
              : "question"
            : "paused";
      setNotice({ conversationId: id, kind });
      store.setAssistantAttention(true);
    });
    store.setAssistantWorking(latest.some(isActive));
    // The signature summarizes what changed; recomputing on every render would resend the notice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, watch.join("|")]);

  // Opening the conversation in question resolves the notice.
  useEffect(() => {
    if (open && notice && state.activeId === notice.conversationId) {
      setNotice(null);
      useUIStore.getState().setAssistantAttention(false);
    }
  }, [open, notice, state.activeId]);

  if (!notice) return null;
  const view = async () => {
    await runtime.select(notice.conversationId);
    useUIStore.getState().openAssistant();
    setNotice(null);
  };
  const text = {
    done: t("assistant.run.toastDone"),
    confirm: t("assistant.run.toastConfirm"),
    question: t("assistant.run.toastQuestion"),
    paused: t("assistant.run.toastPaused"),
  }[notice.kind];
  return (
    <div className={styles.notice} role="status" data-kind={notice.kind}>
      <span className={styles.dot} aria-hidden="true" />
      <p className={styles.text}>{text}</p>
      <button type="button" className={styles.view} onClick={() => void view()}>
        {t("assistant.run.toastView")}
      </button>
      <button type="button" className={styles.close} aria-label={t("common.close")} onClick={() => setNotice(null)}>
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
        </svg>
      </button>
    </div>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { dispatchAssistantMutationConfirmed } from "@/lib/assistant";
import type { AssistantPromptDocument, AssistantRun } from "@shared/assistant";
import { useAssistantRuntime } from "./assistantRuntime";
import { useUIStore } from "@/lib/store";
import { BrandMark } from "@/components/BrandMark";
import { renderMarkdownLite, safeHref } from "@/features/writing/markdown";
import { durableResumeBody, effectToAnnounce, isStaleDurableRun, visibleRunTurns } from "./durableAssistantContract";
import styles from "./DurableAssistantPanel.module.css";

const AddGlyph = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M10 4v12M4 10h12" />
  </svg>
);
const SendGlyph = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 18 18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 14.5V4M9 4l-4 4M9 4l4 4" />
  </svg>
);
const StopGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <rect x="2" y="2" width="10" height="10" rx="2" fill="currentColor" />
  </svg>
);
const RemoveGlyph = () => (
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
);
const CheckGlyph = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 14 14"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 7.4l2.6 2.6L11 4.4" />
  </svg>
);
const ChevronGlyph = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4.5 3l3 3-3 3" />
  </svg>
);

const isActive = (run: AssistantRun) => run.status === "queued" || run.status === "running";

/** Reason for the pause in human language; `null` when there is nothing to explain beyond the pending items. */
function pauseCopy(reason: string | undefined): { key: string; resumable: boolean } | null {
  if (reason === "budget_user_neurons") return { key: "assistant.run.dailyBudget", resumable: false };
  if (reason?.startsWith("budget_") && reason !== "budget_steps")
    return { key: "assistant.run.budget", resumable: false };
  if (reason === "ai_not_configured") return { key: "assistant.run.unavailable", resumable: false };
  if (reason === "context_capacity") return { key: "assistant.run.pauseContext", resumable: false };
  if (reason === "execution_capacity" || reason === "budget_steps")
    return { key: "assistant.run.pauseCapacity", resumable: true };
  if (reason === "provider_busy") return { key: "assistant.run.pauseBusy", resumable: true };
  if (reason) return { key: "assistant.run.pauseInterrupted", resumable: true };
  return null;
}

/** Shows "you can leave" only once the wait has passed a few seconds. */
function useLongWait(active: boolean) {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!active) {
      setLong(false);
      return;
    }
    const timer = setTimeout(() => setLong(true), 8000);
    return () => clearTimeout(timer);
  }, [active]);
  return long;
}

function RunProgress({ run }: { run: AssistantRun }) {
  const { t } = useTranslation(),
    long = useLongWait(isActive(run));
  if (!isActive(run)) return null;
  const current = run.steps.find((step) => step.status !== "done");
  const label = run.progress
    ? t("assistant.run.applying", run.progress)
    : !run.steps.length
      ? t("assistant.run.understanding")
      : (current?.description ?? t("assistant.run.thinking"));
  return (
    <div className={styles.wait}>
      {run.ack && <p className={styles.ack}>{run.ack}</p>}
      <div className={styles.working} aria-live="polite">
        <span className={styles.pulse} aria-hidden="true" />
        <span>{label}</span>
      </div>
      {run.progress && (
        <div
          className={styles.bar}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={run.progress.total}
          aria-valuenow={run.progress.done}
        >
          <span style={{ width: `${Math.round((run.progress.done / Math.max(1, run.progress.total)) * 100)}%` }} />
        </div>
      )}
      {long && <p className={styles.leave}>{t("assistant.run.leaveHint")}</p>}
    </div>
  );
}

function RunSteps({ run }: { run: AssistantRun }) {
  const { t } = useTranslation(),
    active = isActive(run);
  const done = run.steps.filter((step) => step.status === "done").length;
  const current = active ? run.steps.find((step) => step.status !== "done") : undefined;
  if (!run.steps.length) return null;
  return (
    <details
      className={styles.steps}
      onToggle={(e) => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }}
    >
      <summary>
        <span className={styles.stepsIcon}>
          {done === run.steps.length ? <CheckGlyph /> : <span className={styles.ring} />}
        </span>
        <span className={styles.stepsLabel}>{t("assistant.run.stages")}</span>
        <span className={styles.stepsCount}>{t("assistant.run.progress", { done, total: run.steps.length })}</span>
        <span className={styles.chevron}>
          <ChevronGlyph />
        </span>
      </summary>
      <ol>
        {run.steps.map((step) => (
          <li key={step.id} data-state={step.status === "done" ? "done" : step === current ? "current" : "pending"}>
            <span className={styles.stepMark} aria-hidden="true">
              {step.status === "done" ? <CheckGlyph /> : null}
            </span>
            <span>{step.description}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function DurableAssistantPanel({ intro }: { intro?: ReactNode }) {
  const { t, i18n } = useTranslation(),
    { state, runtime } = useAssistantRuntime(),
    query = useQueryClient();
  const mode = "auto" as const;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [waitHint, setWaitHint] = useState(false);
  const [file, setFile] = useState<File | null>(null),
    [fileError, setFileError] = useState<"budget" | "unavailable" | null>(null);
  const composeRef = useRef<HTMLTextAreaElement | null>(null),
    feedRef = useRef<HTMLDivElement | null>(null),
    pinned = useRef(true);
  const inspected = useRef<{ file: File; document: AssistantPromptDocument } | null>(null);
  const retry = useRef<{
    id: string;
    message: string;
    conversation: string;
    mode: typeof mode;
    file: File | null;
  } | null>(null);
  const notified = useRef(new Set<string>()),
    looked = useRef(new Set<string>());
  // Synchronous lock: two quick taps must not become two requests (the `busy` state arrives late).
  const sending = useRef(false);
  const text = state.drafts[state.activeId ?? "new"] ?? "";
  const runs = useQuery({
    queryKey: ["assistant-runs", runtime.ownerId, state.activeId],
    enabled: !!state.activeId,
    queryFn: () => api.get<{ runs: AssistantRun[] }>("/assistant/runs?conversation_id=" + state.activeId),
    refetchInterval: (q) => (q.state.data?.runs.some(isActive) ? 1500 : false),
  });
  const ordered = [...(runs.data?.runs ?? [])].reverse();
  const running = ordered.find(isActive);
  const legacy = state.messages[state.activeId ?? ""] ?? [];
  useEffect(() => {
    const id = state.activeId;
    if (!runs.data || !id) return;
    const announce = effectToAnnounce(runs.data.runs, notified.current, !looked.current.has(id));
    looked.current.add(id);
    if (announce) dispatchAssistantMutationConfirmed(undefined, announce);
  }, [runs.data, state.activeId]);
  // As in a chat: follows the reply while the person is at the end; if they scrolled up to reread, does not pull
  // them back.
  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (feed && pinned.current) feed.scrollTop = feed.scrollHeight;
  }, [runs.data, legacy, state.activeId]);
  useEffect(() => {
    pinned.current = true;
  }, [state.activeId]);
  const ensureConversation = async () => {
    if (state.activeId) return state.activeId;
    if (retry.current) return retry.current.conversation;
    const created = await api.post<{ conversation: { id: string } }>("/assistant/conversations", {});
    await runtime.refreshList();
    return created.conversation.id;
  };
  const action = async (run: AssistantRun, operation: string, body: unknown = {}) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(false);
    try {
      await api.post("/assistant/runs/" + run.id + "/" + operation, body);
      if (operation === "undo") dispatchAssistantMutationConfirmed();
      else if (operation !== "stop") useUIStore.getState().watchAssistantConversation(run.conversation_id);
      await runs.refetch();
    } catch {
      setError(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const documentForPrompt = async () => {
    if (!file) return undefined;
    if (inspected.current?.file === file) return inspected.current.document;
    const form = new FormData();
    form.set("file", file);
    const response = await fetch("/api/assistant/attachments/inspect", {
      method: "POST",
      credentials: "include",
      body: form,
    });
    if (!response.ok) {
      setFileError(response.status === 429 ? "budget" : response.status === 503 ? "unavailable" : null);
      throw new Error("file_inspection_failed");
    }
    const result = (await response.json()) as { ok: boolean; document?: AssistantPromptDocument };
    if (!result.ok || !result.document) throw new Error("file_inspection_failed");
    inspected.current = { file, document: result.document };
    return result.document;
  };
  const send = async () => {
    if (!text.trim()) return;
    // A second send while the first is going out does not vanish: the text stays in the box, with a notice (A9).
    if (busy || sending.current) {
      setWaitHint(true);
      return;
    }
    sending.current = true;
    const originalId = state.activeId,
      sent = text;
    setBusy(true);
    setError(false);
    setFileError(null);
    pinned.current = true;
    try {
      const document = await documentForPrompt();
      const waiting = runs.data?.runs.find((r) => r.status === "waiting");
      // The reply goes to the run that is waiting, including a "confirmo" instead of the button; a new run would
      // not know the pending question.
      if (waiting) {
        const attempt =
          retry.current?.message === text &&
          retry.current.conversation === waiting.conversation_id &&
          retry.current.mode === mode &&
          retry.current.file === file
            ? retry.current
            : { id: crypto.randomUUID(), message: text, conversation: waiting.conversation_id, mode, file };
        retry.current = attempt;
        await api.post(
          "/assistant/runs/" + waiting.id + "/resume",
          durableResumeBody(waiting, text, document, attempt.id),
        );
      } else {
        const conversation = await ensureConversation();
        const attempt =
          retry.current?.message === text &&
          retry.current.conversation === conversation &&
          retry.current.mode === mode &&
          retry.current.file === file
            ? retry.current
            : { id: crypto.randomUUID(), message: text, conversation, mode, file };
        retry.current = attempt;
        await api.post("/assistant/runs", {
          conversation_id: conversation,
          request_id: attempt.id,
          message: text,
          authorization: mode,
          locale: i18n.language,
          viewer_tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
          document,
        });
        if (runtime.getSnapshot().activeId === originalId) await runtime.select(conversation);
        // The conversation title is born from the first message; the list needs to know right away.
        await runtime.refreshList();
      }
      const watched = runtime.getSnapshot().activeId ?? waiting?.conversation_id;
      if (watched) useUIStore.getState().watchAssistantConversation(watched);
      retry.current = null;
      inspected.current = null;
      setFile(null);
      // Only the text that was sent leaves the box; what the person typed meanwhile stays.
      const typed = runtime.getSnapshot().drafts[originalId ?? "new"] ?? "";
      runtime.setDraft(typed !== sent ? typed : "");
      setWaitHint(false);
      if (composeRef.current) composeRef.current.style.height = "auto";
      await query.invalidateQueries({ queryKey: ["assistant-runs", runtime.ownerId] });
    } catch (failure) {
      if (isStaleDurableRun(failure)) await runs.refetch();
      else setError(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  // While a run is working and there is no new text, the send button becomes the stop button (as in other chats).
  const stopping = !!running && !text.trim();
  return (
    <section className={styles.panel}>
      <div
        className={`${styles.feed} ${!legacy.length && !ordered.length ? styles.emptyFeed : ""}`}
        ref={feedRef}
        onScroll={(e) => {
          const node = e.currentTarget;
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
        }}
      >
        <div className={styles.thread}>
          {runs.isLoading && (
            <p className={styles.intro} role="status">
              {t("common.loading")}
            </p>
          )}
          {runs.isError && (
            <div className={styles.loadState} role="alert">
              <p>{t("assistant.run.error")}</p>
              <button
                type="button"
                className={styles.secondary}
                disabled={runs.isFetching}
                onClick={() => void runs.refetch()}
              >
                {t("assistant.conversations.reload")}
              </button>
            </div>
          )}
          {!legacy.length && !ordered.length && !runs.isLoading && !runs.isError ? (
            <div className={styles.empty}>
              <BrandMark className={styles.emptyMark} />
              <h2>{t("assistant.welcome")}</h2>
              {intro && <p className={styles.intro}>{intro}</p>}
            </div>
          ) : (
            intro && <p className={styles.intro}>{intro}</p>
          )}
          {legacy.map((message) =>
            message.role === "user" ? (
              <div className={styles.user} key={message.id}>
                <p>{message.content}</p>
              </div>
            ) : (
              <div className={styles.assistant} key={message.id}>
                {renderMarkdownLite(message.content)}
              </div>
            ),
          )}
          {ordered.map((run) => {
            const pause = run.status === "paused" ? pauseCopy(run.pause_reason) : null;
            // "unverified_effects" is the server's bookkeeping, not something to show the person (A8).
            const pending =
              run.status === "paused" && !pause ? run.pending.filter((p) => p !== "unverified_effects") : [];
            const silentPause = run.status === "paused" && !pause && !pending.length;
            return (
              <article className={styles.run} key={run.id}>
                {visibleRunTurns(run).map((turn) =>
                  turn.role === "user" ? (
                    <div className={styles.user} key={turn.id}>
                      <p>{turn.content}</p>
                    </div>
                  ) : (
                    <div className={styles.assistant} key={turn.id}>
                      {renderMarkdownLite(turn.content)}
                    </div>
                  ),
                )}
                <RunProgress run={run} />
                <RunSteps run={run} />
                {run.stalled && (
                  <div className={styles.notice} role="status">
                    <p>{t("assistant.run.stalled")}</p>
                    <div className={styles.actions}>
                      <button className={styles.primary} disabled={busy} onClick={() => void action(run, "retry")}>
                        {t("assistant.run.retryRequest")}
                      </button>
                      <button className={styles.secondary} disabled={busy} onClick={() => void action(run, "stop")}>
                        {t("assistant.run.stop")}
                      </button>
                    </div>
                  </div>
                )}
                {run.status === "waiting" && run.authorization === "analyze" && !run.confirmation && (
                  <p className={styles.meta}>{t("assistant.run.analysisState")}</p>
                )}
                {run.confirmation && (
                  <div className={styles.notice}>
                    {run.message && <div className={styles.assistant}>{renderMarkdownLite(run.message)}</div>}
                    {!!run.confirmation.items?.length && (
                      <ul>
                        {run.confirmation.items.map((item, i) => (
                          <li key={i}>{item}</li>
                        ))}
                      </ul>
                    )}
                    <div className={styles.actions}>
                      <button
                        className={styles.primary}
                        disabled={busy}
                        onClick={() =>
                          void action(run, "confirm", { effect_id: run.confirmation!.effect_id, approve: true })
                        }
                      >
                        {t("assistant.run.confirm")}
                      </button>
                      <button
                        className={styles.secondary}
                        disabled={busy}
                        onClick={() =>
                          void action(run, "confirm", { effect_id: run.confirmation!.effect_id, approve: false })
                        }
                      >
                        {t("assistant.run.decline")}
                      </button>
                    </div>
                  </div>
                )}
                {run.status === "paused" && (
                  <div className={styles.notice}>
                    {pause && <p>{t(pause.key)}</p>}
                    {silentPause && <p>{t("assistant.run.pauseInterrupted")}</p>}
                    {!!pending.length && (
                      <>
                        <p className={styles.noticeTitle}>{t("assistant.run.pending")}</p>
                        <ul>
                          {pending.map((p, i) => (
                            <li key={i}>{p}</li>
                          ))}
                        </ul>
                      </>
                    )}
                    {(pause?.resumable ?? true) && (
                      <div className={styles.actions}>
                        <button className={styles.primary} disabled={busy} onClick={() => void action(run, "resume")}>
                          {t("assistant.run.resume")}
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {run.status === "failed" && (
                  <div className={styles.notice} role="status">
                    <p>{t("assistant.run.error")}</p>
                    <div className={styles.actions}>
                      <button
                        className={styles.secondary}
                        onClick={() => {
                          // Puts the request back in the text box: the person reviews and sends again.
                          const last = [...visibleRunTurns(run)].reverse().find((turn) => turn.role === "user");
                          if (last) runtime.setDraft(last.content);
                          composeRef.current?.focus();
                        }}
                      >
                        {t("assistant.run.retryRequest")}
                      </button>
                    </div>
                  </div>
                )}
                {!!run.undo && !run.undone && run.status !== "cancelled" && (
                  <div className={styles.actions}>
                    <button className={styles.secondary} disabled={busy} onClick={() => void action(run, "undo")}>
                      {t("assistant.run.undo")}
                    </button>
                  </div>
                )}
                {run.undone !== undefined && (
                  <p className={styles.meta}>{t("assistant.run.undone", { count: run.undone })}</p>
                )}
                {run.status === "cancelled" && (
                  <p className={styles.meta}>
                    {t(run.effects.length ? "assistant.run.cancelledKept" : "assistant.run.cancelledNothing")}
                  </p>
                )}
                {(!!run.effects.length || !!run.evidence.length) && (
                  <div className={styles.meta}>
                    {!!run.effects.length && (
                      <span>
                        {t("assistant.run.effects")}: {run.effects.length}
                      </span>
                    )}
                    {!!run.evidence.length && (
                      <details className={styles.sources}>
                        <summary>
                          {t("assistant.run.sources")} ({run.evidence.length})
                        </summary>
                        <ul>
                          {run.evidence.map((e, i) => {
                            const href = safeHref(e.url);
                            return (
                              <li key={i}>
                                {href ? (
                                  <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                                    {e.title || e.url}
                                  </a>
                                ) : (
                                  e.title || e.url
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
              </article>
            );
          })}
          {waitHint && busy && (
            <p role="status" className={styles.meta}>
              {t("assistant.run.waitToSend")}
            </p>
          )}
          {error && (
            <p role="alert" className={styles.error}>
              {t("assistant.run." + (fileError ?? "error"))}
            </p>
          )}
        </div>
      </div>
      <form
        className={styles.compose}
        onSubmit={(event) => {
          event.preventDefault();
          if (stopping) void action(running!, "stop");
          else void send();
        }}
      >
        <div className={styles.composerSurface}>
          {file && (
            <div className={styles.file}>
              <span>{file.name}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setFile(null);
                  inspected.current = null;
                  retry.current = null;
                }}
                aria-label={t("assistant.run.removeFile")}
              >
                <RemoveGlyph />
              </button>
            </div>
          )}
          <textarea
            ref={composeRef}
            aria-label={t("assistant.placeholder")}
            placeholder={t("assistant.placeholder")}
            value={text}
            maxLength={12000}
            rows={1}
            onChange={(e) => runtime.setDraft(e.target.value)}
            onInput={(e) => {
              const node = e.currentTarget;
              node.style.height = "auto";
              node.style.height = `${Math.min(node.scrollHeight, 176)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className={styles.composerToolbar}>
            <label
              className={styles.attachment}
              aria-label={t("assistant.run.attach")}
              title={t("assistant.run.attach")}
            >
              <AddGlyph />
              <input
                type="file"
                disabled={busy}
                aria-label={t("assistant.run.attach")}
                accept=".pdf,.txt,.md,image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  e.currentTarget.value = "";
                  inspected.current = null;
                  retry.current = null;
                }}
              />
            </label>
            {stopping ? (
              <button
                className={styles.send}
                disabled={busy}
                type="submit"
                aria-label={t("assistant.stopA11y")}
                title={t("assistant.run.stop")}
              >
                <StopGlyph />
              </button>
            ) : (
              <button
                className={styles.send}
                disabled={busy || !text.trim()}
                type="submit"
                aria-label={t("assistant.run.send")}
                title={t("assistant.run.send")}
              >
                <SendGlyph />
              </button>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}

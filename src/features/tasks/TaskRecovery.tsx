import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { TaskSyncDocument } from "@shared/tasks/sync";
import { Sheet } from "@/components/Sheet";
import type { TaskRuntime, TaskConnection } from "./local/runtime";
import { canRecoverTaskOperation, type TaskRecoveryReview } from "./local/recovery";
import { TaskLocalError } from "./local/store";
import styles from "./tasks.module.css";

type Props = { runtime: TaskRuntime; onClose: () => void };
type Field = [label: string, value: string];

function fields(document: TaskSyncDocument | null, t: TFunction): Field[] {
  if (!document || document.deleted) return [];
  const empty = t("tasks.recovery.notSet");
  if (document.resource === "source") {
    const sections = Array.isArray(document.data.config.sections)
      ? document.data.config.sections
          .map((section) => (typeof section === "object" && section && "label" in section ? String(section.label) : ""))
          .filter(Boolean)
          .join(", ")
      : "";
    return [
      ["tasks.recovery.field.title", document.data.title || empty],
      ["tasks.recovery.field.sections", sections || empty],
    ];
  }
  if (document.resource === "completion") {
    return [["tasks.recovery.field.status", t(document.deleted ? "tasks.recovery.open" : "tasks.recovery.done")]];
  }
  const payload = document.data.payload;
  const text = (key: string) => (typeof payload[key] === "string" && payload[key] ? String(payload[key]) : empty);
  return [
    ["tasks.recovery.field.title", document.data.title || empty],
    ["tasks.recovery.field.note", text("note")],
    ["tasks.recovery.field.date", text("date")],
    ["tasks.recovery.field.section", text("section")],
    ["tasks.recovery.field.tone", text("tone")],
    ["tasks.recovery.field.status", text("state")],
    [
      "tasks.recovery.field.assignee",
      t(document.data.assignee_id ? "tasks.recovery.assigned" : "tasks.recovery.unassigned"),
    ],
  ];
}

function Version({ title, document }: { title: string; document: TaskSyncDocument | null }) {
  const { t } = useTranslation();
  const rows = fields(document, t);
  return (
    <section className="tasks-recovery-version">
      <h3>{title}</h3>
      {!document || document.deleted ? (
        <p>{t(document?.deleted ? "tasks.recovery.deleted" : "tasks.recovery.missing")}</p>
      ) : (
        <dl>
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{t(label)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function TaskRecovery({ runtime, onClose }: Props) {
  const { t } = useTranslation();
  const connection = useSyncExternalStore(runtime.subscribe, runtime.snapshot);
  const [review, setReview] = useState<TaskRecoveryReview | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);
  const resolving = useRef(false);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true);
    setReview(null);
    setMessage(null);
    setError(null);
    try {
      const store = await runtime.store();
      const pending = await store.pending();
      const head = pending.find((entry) => !entry.dependsOn && canRecoverTaskOperation(entry));
      if (!head) {
        if (current === generation.current) setMessage("tasks.recovery.empty");
        return;
      }
      const next = await store.reviewRecovery(head.operationId);
      if (current !== generation.current) return;
      setReview(next);
      await runtime.refresh(null);
    } catch (failure) {
      if (current === generation.current) setError(failure);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, [runtime]);

  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);

  const choose = async (choice: "canonical" | "local") => {
    if (!review || busy || resolving.current || !connection.online) return;
    resolving.current = true;
    setBusy(true);
    setError(null);
    try {
      await (
        await runtime.store()
      ).resolve({ operationId: review.operation.operationId, resolution: { token: review.token, choice } });
    } catch (failure) {
      setReview(null);
      setError(failure);
      resolving.current = false;
      setBusy(false);
      return;
    }
    await runtime.refresh(null);
    void runtime.synchronize();
    resolving.current = false;
    setBusy(false);
    onClose();
  };

  const localAllowed =
    !!review?.canonical && !review.canonical.deleted && review.operation.change.type !== "item.create";
  let errorMessage = error ? t("tasks.recovery.error") : null;
  if (error instanceof TaskLocalError) {
    if (error.code === "stale_recovery_review") errorMessage = t("tasks.recovery.stale");
    if (error.code === "web_locks_required_for_recovery") errorMessage = t("tasks.recovery.browserUnavailable");
  }

  return (
    <Sheet label={t("tasks.recovery.title")} onClose={onClose} className={styles.page}>
      <div className="tasks-recovery">
        <header>
          <h2>{t("tasks.recovery.title")}</h2>
          {!errorMessage && <p>{t("tasks.recovery.intro")}</p>}
        </header>
        {busy && !review && <p role="status">{t("common.loading")}</p>}
        {message && <p role="status">{t(message)}</p>}
        {errorMessage && (
          <p role="alert" className="tasks-recovery-error">
            {errorMessage}
          </p>
        )}
        {!connection.online && <p>{t("tasks.recovery.offline")}</p>}
        {errorMessage && !review && (
          <div className="tasks-recovery-actions">
            <button type="button" onClick={onClose}>
              {t("common.close")}
            </button>
          </div>
        )}
        {review && (
          <>
            <div className="tasks-recovery-versions">
              <Version title={t("tasks.recovery.mine")} document={review.intended} />
              <Version title={t("tasks.recovery.synced")} document={review.canonical} />
            </div>
            <div className="tasks-recovery-notes">
              <p>{t("tasks.recovery.retained")}</p>
              {review.subsequent.length > 0 && (
                <p>{t("tasks.recovery.subsequent", { count: review.subsequent.length })}</p>
              )}
              {!localAllowed && <p>{t("tasks.recovery.localUnavailable")}</p>}
            </div>
            <div className="tasks-recovery-actions">
              <button
                type="button"
                disabled={busy || !connection.online || !localAllowed}
                onClick={() => void choose("local")}
              >
                {t("tasks.recovery.reapply")}
              </button>
              <button type="button" disabled={busy || !connection.online} onClick={() => void choose("canonical")}>
                {t("tasks.recovery.discard")}
              </button>
              <button type="button" onClick={onClose}>
                {t("common.close")}
              </button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

export function TaskSyncStatus({ runtime, state }: { runtime: TaskRuntime | null; state: TaskConnection }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!runtime || state.blocked === 0) return null;
  return (
    <>
      <div className="tasks-sync-status" role="status">
        <p>{t("tasks.sync.blocked", { count: state.blocked })}</p>
        <button type="button" onClick={() => setOpen(true)}>
          {t("tasks.sync.review")}
        </button>
      </div>
      {open && <TaskRecovery runtime={runtime} onClose={() => setOpen(false)} />}
    </>
  );
}

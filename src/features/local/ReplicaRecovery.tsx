import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "@/components/Sheet";
import type { ReplicaRecoveryReview, ReplicaRecoveryResolution } from "./recovery";
import "./replica-recovery.css";

type ReplicaDocument = { version: number; deleted: boolean; data: unknown };
type ReplicaPending = {
  operationId: string;
  change: unknown;
  problem: string | null;
  dependsOn: string | null;
  receiptVersion: number | null;
};
type ReplicaStore = {
  pending(): Promise<ReplicaPending[]>;
  reviewRecovery(operationId: string): Promise<ReplicaRecoveryReview<unknown, ReplicaDocument, unknown>>;
  resolve(input: {
    operationId: string;
    resolution: ReplicaRecoveryResolution;
  }): Promise<{ operation_id: string | null }>;
};
export type RecoverableReplicaRuntime = {
  store(): Promise<ReplicaStore>;
  refresh(error?: string | null): Promise<void>;
  synchronize(): Promise<void> | undefined;
};
export type ReplicaConnection = { blocked: number; online: boolean };

const hidden = new Set([
  "id",
  "user_id",
  "source_id",
  "created_by",
  "assignee_id",
  "updated_at",
  "created_at",
  "completed_at",
]);
function visible(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(visible);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !hidden.has(key))
      .map(([key, entry]) => [key, visible(entry)]),
  );
}

function format(value: unknown, locale: string): string {
  if (typeof value === "number") return new Intl.NumberFormat(locale).format(value);
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "✓" : "—";
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.map((entry) => format(entry, locale)).join(", ");
  return (
    Object.values(value as Record<string, unknown>)
      .map((entry) => format(entry, locale))
      .filter((entry) => entry !== "—")
      .join(" · ") || "—"
  );
}

function Version({
  document,
  label,
  missingLabel,
  locale,
}: {
  document: ReplicaDocument | null;
  label: string;
  missingLabel: string;
  locale: string;
}) {
  if (!document || document.deleted)
    return (
      <section className="replica-recovery-version">
        <h3>{label}</h3>
        <p>{missingLabel}</p>
      </section>
    );
  const data = visible(document.data) as Record<string, unknown>;
  const title = typeof data?.title === "string" ? data.title : null;
  const details = data && typeof data === "object" ? Object.entries(data).filter(([key]) => key !== "title") : [];
  return (
    <section className="replica-recovery-version">
      <h3>{label}</h3>
      {title && <h4>{title}</h4>}
      {details.length > 0 && (
        <ul>
          {details.map(([key, value]) => (
            <li key={key}>{format(value, locale)}</li>
          ))}
        </ul>
      )}
      {!title && details.length === 0 && <p>—</p>}
    </section>
  );
}

export function ReplicaConflictVersions({
  local,
  canonical,
  localLabel,
  canonicalLabel,
  missingLabel,
  locale,
}: {
  local: ReplicaDocument | null;
  canonical: ReplicaDocument | null;
  localLabel: string;
  canonicalLabel: string;
  missingLabel: string;
  locale: string;
}) {
  return (
    <div className="replica-recovery-versions">
      <Version document={local} label={localLabel} missingLabel={missingLabel} locale={locale} />
      <Version document={canonical} label={canonicalLabel} missingLabel={missingLabel} locale={locale} />
    </div>
  );
}

function ReplicaRecovery({
  runtime,
  name,
  onClose,
}: {
  runtime: RecoverableReplicaRuntime;
  name: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [review, setReview] = useState<ReplicaRecoveryReview<unknown, ReplicaDocument, unknown> | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const resolving = useRef(false);
  const load = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true);
    setError(false);
    setReview(null);
    try {
      const store = await runtime.store();
      const head = (await store.pending()).find(
        (entry) => !entry.dependsOn && !!entry.problem && entry.receiptVersion === null,
      );
      if (head) setReview(await store.reviewRecovery(head.operationId));
    } catch {
      if (current === generation.current) setError(true);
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
    if (!review || busy || resolving.current) return;
    resolving.current = true;
    setBusy(true);
    setError(false);
    try {
      await (
        await runtime.store()
      ).resolve({ operationId: review.operation.operationId, resolution: { token: review.token, choice } });
      await runtime.refresh(null);
      void runtime.synchronize();
      onClose();
    } catch {
      setError(true);
      setBusy(false);
      resolving.current = false;
    }
  };
  const localAllowed = review?.localAvailable === true;
  return (
    <Sheet label={t("sync.recovery.title", { name })} onClose={onClose} className="replica-recovery-sheet">
      <div className="replica-recovery">
        <header>
          <h2>{t("sync.recovery.title", { name })}</h2>
          <p>{t("sync.recovery.intro")}</p>
        </header>
        {busy && !review && <p role="status">{t("common.loading")}</p>}
        {!busy && !review && !error && <p role="status">{t("tasks.recovery.empty")}</p>}
        {error && (
          <p role="alert" className="replica-recovery-error">
            {t("tasks.recovery.error")}
          </p>
        )}
        {review && (
          <>
            <ReplicaConflictVersions
              local={review.intended}
              canonical={review.canonical}
              localLabel={t("tasks.recovery.mine")}
              canonicalLabel={t("tasks.recovery.synced")}
              missingLabel={t("tasks.recovery.missing")}
              locale={i18n.language}
            />
            <p className="replica-recovery-note">{t("tasks.recovery.retained")}</p>
            {!localAllowed && <p className="replica-recovery-note">{t("tasks.recovery.localUnavailable")}</p>}
            <div className="replica-recovery-actions">
              <button type="button" disabled={busy || !localAllowed} onClick={() => void choose("local")}>
                {t("tasks.recovery.reapply")}
              </button>
              <button type="button" disabled={busy} onClick={() => void choose("canonical")}>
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

export function ReplicaSyncStatus({
  runtime,
  state,
  name,
}: {
  runtime: RecoverableReplicaRuntime | null;
  state: ReplicaConnection;
  name: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!runtime || state.blocked === 0) return null;
  return (
    <>
      <div className="replica-sync-status" role="status">
        <p>{t("sync.blocked", { count: state.blocked, name })}</p>
        <button type="button" disabled={!state.online} onClick={() => setOpen(true)}>
          {t("tasks.sync.review")}
        </button>
      </div>
      {open && <ReplicaRecovery runtime={runtime} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { WritingSyncDocument } from "../../../shared/writing/sync";
import { Sheet } from "@/components/Sheet";
import type { WritingConnection, WritingRuntime } from "./local/runtime";
import { canRecoverWritingOperation, type WritingRecoveryReview } from "./local/recovery";
import { WritingLocalError } from "./local/store";

type VersionProps = {
  document: WritingSyncDocument | null;
  label: string;
  missingLabel: string;
};

function WritingVersion({ document, label, missingLabel }: VersionProps) {
  return (
    <section className="wr-recovery-version">
      <h3>{label}</h3>
      {!document || document.deleted ? (
        <p>{missingLabel}</p>
      ) : (
        <>
          <h4>{document.data.title || "—"}</h4>
          <div className="wr-recovery-body">{document.data.body || "—"}</div>
        </>
      )}
    </section>
  );
}

export function WritingConflictVersions({
  local,
  canonical,
  localLabel,
  canonicalLabel,
  missingLabel,
}: {
  local: WritingSyncDocument | null;
  canonical: WritingSyncDocument | null;
  localLabel: string;
  canonicalLabel: string;
  missingLabel: string;
}) {
  return (
    <div className="wr-recovery-versions">
      <WritingVersion document={local} label={localLabel} missingLabel={missingLabel} />
      <WritingVersion document={canonical} label={canonicalLabel} missingLabel={missingLabel} />
    </div>
  );
}

function WritingRecovery({ runtime, onClose }: { runtime: WritingRuntime; onClose: () => void }) {
  const { t } = useTranslation();
  const connection = useSyncExternalStore(runtime.subscribe, runtime.snapshot);
  const [review, setReview] = useState<WritingRecoveryReview | null>(null);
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
      const head = (await store.pending()).find((entry) => !entry.dependsOn && canRecoverWritingOperation(entry));
      if (!head) {
        if (current === generation.current) setMessage("tasks.recovery.empty");
        return;
      }
      const next = await store.reviewRecovery(head.operationId);
      if (current === generation.current) setReview(next);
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
      await runtime.refresh(null);
      void runtime.synchronize();
      onClose();
    } catch (failure) {
      setReview(null);
      setError(failure);
      resolving.current = false;
      setBusy(false);
    }
  };

  const localAllowed =
    !!review?.canonical && !review.canonical.deleted && review.operation.change.type !== "page.create";
  const errorMessage =
    error instanceof WritingLocalError && error.code === "stale_recovery_review"
      ? t("tasks.recovery.stale")
      : error
        ? t("tasks.recovery.error")
        : null;

  return (
    <Sheet label={t("writing.recovery.title")} onClose={onClose} className="wr-recovery-sheet">
      <div className="wr-recovery">
        <header>
          <h2>{t("writing.recovery.title")}</h2>
          <p>{t("writing.recovery.intro")}</p>
        </header>
        {busy && !review && <p role="status">{t("common.loading")}</p>}
        {message && <p role="status">{t(message)}</p>}
        {errorMessage && (
          <p role="alert" className="wr-recovery-error">
            {errorMessage}
          </p>
        )}
        {!connection.online && <p>{t("tasks.recovery.offline")}</p>}
        {review && (
          <>
            <WritingConflictVersions
              local={review.intended}
              canonical={review.canonical}
              localLabel={t("tasks.recovery.mine")}
              canonicalLabel={t("tasks.recovery.synced")}
              missingLabel={t("tasks.recovery.missing")}
            />
            <div className="wr-recovery-notes">
              <p>{t("tasks.recovery.retained")}</p>
              {review.subsequent.length > 0 && (
                <p>{t("tasks.recovery.subsequent", { count: review.subsequent.length })}</p>
              )}
              {!localAllowed && <p>{t("tasks.recovery.localUnavailable")}</p>}
            </div>
            <div className="wr-recovery-actions">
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

export function WritingSyncStatus({ runtime, state }: { runtime: WritingRuntime | null; state: WritingConnection }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!runtime || state.blocked === 0) return null;
  return (
    <>
      <div className="wr-sync-status" role="status">
        <p>{t("writing.sync.blocked", { count: state.blocked })}</p>
        <button type="button" onClick={() => setOpen(true)}>
          {t("tasks.sync.review")}
        </button>
      </div>
      {open && <WritingRecovery runtime={runtime} onClose={() => setOpen(false)} />}
    </>
  );
}

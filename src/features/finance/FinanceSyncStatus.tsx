import type { TFunction } from "i18next";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { getOfflineAssetsState, subscribeOfflineAssets } from "@/lib/offlineAssets";
import { isNativeApp } from "@/lib/native";
import controls from "./finance.module.css";
import styles from "./financeSync.module.css";

export interface FinanceSyncStatusProps {
  state: {
    ready: boolean;
    pending: number;
    blocked: number;
    error: string | null;
    syncing: boolean;
    online: boolean;
  };
  onRetry: () => void;
  onReview: () => void;
  onLogin: () => void;
  onExport: () => void;
}

function financeErrorKey(error: unknown): string {
  const detail =
    error && typeof error === "object"
      ? (error as { code?: unknown; name?: unknown; message?: unknown; status?: unknown })
      : null;
  const code =
    typeof error === "string"
      ? error
      : typeof detail?.code === "string"
        ? detail.code
        : detail?.name === "QuotaExceededError"
          ? detail.name
          : detail?.status === 401
            ? "session_expired"
            : detail?.message;

  switch (code) {
    case "session_expired":
      return "finance.sync.expiredSession";
    case "account_mismatch":
      return "finance.sync.accountMismatch";
    case "locked":
    case "closed":
      return "finance.sync.localLocked";
    case "reset_required":
    case "recovery_protocol_required":
    case "invalid_cursor":
      return "finance.sync.expiredCursor";
    case "missing_key":
    case "invalid_key":
    case "unreadable_local_data":
      return "finance.sync.keyLost";
    case "local_storage_unsupported":
      return "finance.sync.storageUnsupported";
    case "QuotaExceededError":
    case "storage_full":
    case "quota_exceeded":
      return "finance.sync.storageQuota";
    case "missing_local_state":
      return "finance.sync.metadataLost";
    case "initial_sync_required":
      return "finance.sync.preparing";
    case "conflict":
    case "stale_recovery_review":
    case "pending_dependency":
    case "idempotency_conflict":
      return "finance.sync.conflict";
    case "account_not_found":
      return "finance.save.accountUnavailable";
    case "not_found":
      return "finance.save.itemUnavailable";
    case "invalid_transfer":
      return "finance.save.invalidTransfer";
    case "last_book":
      return "finance.save.lastBook";
    case "subscription_book_conflict":
      return "finance.save.subscriptionBookConflict";
    case "limit_reached":
      return "finance.save.limitReached";
    case "preview_limit":
      return "finance.save.previewLimit";
    case "premium_required":
    case "forbidden":
      return "finance.sync.accessRequired";
    case "encrypted_content_unavailable":
      return "common.err.encrypted_content_unavailable";
    default:
      return "finance.sync.error";
  }
}

/** Only known messages reach the UI; transport details and entered data stay private. */
export function financeErrorMessage(error: unknown, t: TFunction): string {
  return t(financeErrorKey(error));
}

export function FinanceSaveError({ error, action = "save" }: { error: unknown; action?: "save" | "delete" }) {
  const { t } = useTranslation();
  if (error == null) return null;
  return (
    <div className={styles.saveError} role="alert">
      <p>
        <strong>{t(action === "delete" ? "finance.save.deleteFailed" : "finance.save.failed")}</strong>
      </p>
      <p>
        {financeErrorKey(error) === "finance.sync.storageQuota"
          ? t("finance.save.storageQuota")
          : financeErrorMessage(error, t)}
      </p>
      <p>{t(action === "delete" ? "finance.save.retryDelete" : "finance.save.retry")}</p>
    </div>
  );
}

export function FinanceSyncStatus({ state, onRetry, onReview, onLogin, onExport }: FinanceSyncStatusProps) {
  const { t } = useTranslation();
  const assets = useSyncExternalStore(subscribeOfflineAssets, getOfflineAssetsState, getOfflineAssetsState);
  const errorKey = state.error ? financeErrorKey(state.error) : null;
  const needsLogin =
    errorKey === "finance.sync.expiredSession" ||
    errorKey === "finance.sync.accountMismatch" ||
    errorKey === "finance.sync.localLocked";
  const needsBackup =
    errorKey === "finance.sync.expiredCursor" ||
    errorKey === "finance.sync.keyLost" ||
    errorKey === "finance.sync.metadataLost";
  const needsReview = state.blocked > 0 || errorKey === "finance.sync.conflict";
  const unavailable =
    needsLogin ||
    errorKey === "finance.sync.keyLost" ||
    errorKey === "finance.sync.storageUnsupported" ||
    errorKey === "finance.sync.metadataLost";
  const loading = !state.ready && state.syncing && !state.error;
  const attention = !!state.error || needsReview || (!state.ready && !loading);

  // An error takes precedence over the initial loading state, even during a retry.
  const title =
    errorKey === "finance.sync.storageQuota" && state.ready && state.pending > 0
      ? "finance.sync.savedOnDevice"
      : attention
        ? "finance.sync.interrupted"
        : loading
          ? "finance.sync.loading"
          : state.pending > 0 || !state.online
            ? "finance.sync.savedOnDevice"
            : state.syncing
              ? "finance.sync.syncing"
              : "finance.sync.synced";
  const canRetry = !needsLogin && !needsReview && errorKey !== "finance.sync.keyLost";
  const showRetry = canRetry && (attention || state.pending > 0 || !state.online || state.syncing);
  const showExport = needsBackup || (state.ready && !needsLogin && (state.pending > 0 || needsReview));

  return (
    <div className={styles.status}>
      <div className={styles.messages} role="status" aria-live="polite" aria-atomic="true">
        <p className={styles.title}>{t(title)}</p>
        {errorKey && <p>{t(errorKey)}</p>}
        {!state.ready && !state.error && !loading && (
          <p>{t(state.online ? "finance.sync.initialError" : "finance.sync.preparing")}</p>
        )}
        {state.ready && state.pending > 0 && !unavailable && (
          <p>{t("finance.sync.pending", { count: state.pending })}</p>
        )}
        {state.blocked > 0 && <p>{t("finance.sync.blocked", { count: state.blocked })}</p>}
        {!state.online && <p>{t("finance.sync.offline")}</p>}
        {state.ready && state.pending > 0 && state.syncing && !state.error && <p>{t("finance.sync.syncing")}</p>}
        {/* In the native app the files already come in the package and open without internet; the offline cache
           is not even registered. */}
        {import.meta.env.PROD && !isNativeApp() && !assets.available && (
          <p>
            {t(
              assets.status === "error" || assets.status === "unsupported"
                ? "finance.sync.assetsError"
                : "finance.sync.assetsPreparing",
            )}
          </p>
        )}
        {import.meta.env.PROD && !isNativeApp() && assets.status === "update-ready" && (
          <p>{t("finance.sync.assetsUpdate")}</p>
        )}
      </div>
      {(showRetry || needsLogin || needsReview || showExport) && (
        <div className={styles.actions}>
          {needsLogin && (
            <button type="button" className={controls.cancel} onClick={onLogin}>
              {t("finance.sync.login")}
            </button>
          )}
          {needsReview && (
            <button type="button" className={controls.cancel} onClick={onReview}>
              {t("finance.sync.review")}
            </button>
          )}
          {showRetry && (
            <button type="button" className={controls.cancel} disabled={state.syncing} onClick={onRetry}>
              {t("finance.sync.retry")}
            </button>
          )}
          {showExport && (
            <button type="button" className={controls.cancel} onClick={onExport}>
              {t("finance.sync.export")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

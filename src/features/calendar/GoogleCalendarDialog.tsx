import { useState } from "react";
import { createPortal } from "react-dom";
import styles from "./calendar.module.css";
import { useTranslation } from "react-i18next";
import { VerifyGateNote, useEmailPendente } from "@/components/VerifyGateNote";
import {
  useConnectGoogleCalendar,
  useDisconnectGoogleCalendar,
  useGoogleCalendarStatus,
  useSyncGoogleCalendar,
  googleCalendarSyncDate,
} from "@/lib/agenda";
import { useModalA11y } from "@/lib/useModalA11y";
import { Select } from "@/components/Select";
import type { SourceWithItems } from "@/lib/sources";
import { settingsCalendarsText } from "@/i18n/settingsCalendars";

const TITLE_ID = "eut-google-calendar-title";

export function GoogleCalendarDialog({
  sourceId,
  calendars,
  connectionResult,
  returnTo,
  onClose,
}: {
  sourceId: string;
  calendars?: SourceWithItems[];
  connectionResult?: "connected" | "connection_failed" | null;
  returnTo?: "settings";
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = settingsCalendarsText(i18n.language);
  const ref = useModalA11y<HTMLDivElement>(onClose);
  const status = useGoogleCalendarStatus();
  const connect = useConnectGoogleCalendar();
  const sync = useSyncGoogleCalendar();
  const disconnect = useDisconnectGoogleCalendar();
  // connecting and syncing talk to Google on behalf of the account: they require a confirmed email. Disconnecting
  // is NOT gated: leaving is always allowed.
  const emailPendente = useEmailPendente();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [connectSourceId, setConnectSourceId] = useState(sourceId);
  const busy = connect.isPending || sync.isPending || disconnect.isPending;
  const needsReconnect = !!status.data?.needs_reconnect;
  const syncedAt = googleCalendarSyncDate(status.data?.last_synced_at);
  const lastSync = syncedAt
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(syncedAt)
    : null;

  return createPortal(
    <div className={`${styles.page} eut-dialog-backdrop`} onClick={onClose}>
      <div
        ref={ref}
        className="eut-dialog eut-google-calendar"
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="eut-cal-day-head">
          <h2 id={TITLE_ID} className="eut-dialog-title">
            {t("calendar.google.title")}
          </h2>
          <button type="button" className="eut-cal-dayclose" aria-label={t("calendar.close")} onClick={onClose}>
            ×
          </button>
        </div>

        {/* Two-way is what distinguishes Google from link subscriptions: it is always stated. */}
        <p className="eut-field-hint">
          <strong>{t("calendar.mode.twoWay")}</strong> · {t("calendar.mode.twoWayHelp")}
        </p>
        <p className="eut-field-hint">{t("calendar.mode.otherGoogle")}</p>
        {status.isError || (status.fetchStatus === "paused" && !status.data) ? (
          <div className="eut-google-calendar-body">
            <p className="eut-dialog-error" role="alert">
              {copy.statusError}
            </p>
            <button
              type="button"
              className="eut-btn-outline"
              disabled={status.isFetching}
              onClick={() => void status.refetch()}
            >
              {copy.retry}
            </button>
          </div>
        ) : status.isPending ? (
          <p className="eut-transfer-lede" role="status">
            {t("common.loading")}
          </p>
        ) : status.data?.connected ? (
          <div className="eut-google-calendar-body">
            <p className="eut-transfer-lede">{t("calendar.google.connectedAs", { email: status.data.email })}</p>
            <p className="eut-field-hint">
              {lastSync ? t("calendar.google.automatic", { date: lastSync }) : t("calendar.google.notSynced")}
            </p>
            {!status.data.configured && <p className="eut-dialog-error">{t("calendar.google.notConfigured")}</p>}
            <div aria-live="polite">
              {needsReconnect ? (
                <p className="eut-dialog-error">{t("calendar.google.reconnectRequired")}</p>
              ) : status.data.error || sync.isError ? (
                <p className="eut-field-hint">
                  {t(status.data.has_cached_events ? "calendar.google.syncErrorCached" : "calendar.google.syncError")}
                </p>
              ) : sync.isPending ? (
                <p className="eut-field-hint">{t("calendar.google.syncing")}</p>
              ) : sync.isSuccess && !sync.data?.deferred && !sync.data?.sync_failed ? (
                <p className="eut-field-hint">{copy.synced}</p>
              ) : null}
            </div>
            <div className="eut-account-actions">
              {emailPendente ? (
                <VerifyGateNote />
              ) : needsReconnect ? (
                <button
                  type="button"
                  className="eut-dialog-save"
                  disabled={busy || !status.data.configured || !sourceId}
                  onClick={() => connect.mutate(returnTo ? { source_id: sourceId, return_to: returnTo } : sourceId)}
                >
                  {connect.isPending ? t("common.loading") : t("calendar.google.reconnect")}
                </button>
              ) : (
                <button
                  type="button"
                  className="eut-btn-outline"
                  disabled={busy || !status.data.configured}
                  onClick={() => sync.mutate({})}
                >
                  {sync.isPending ? t("calendar.google.syncing") : t("calendar.google.syncNow")}
                </button>
              )}
              {!confirmDisconnect ? (
                <>
                  <button
                    type="button"
                    className="eut-btn-outline"
                    disabled={busy}
                    onClick={() => setConfirmDisconnect(true)}
                  >
                    {t("calendar.google.disconnect")}
                  </button>
                  <button type="button" className="eut-btn-outline" onClick={onClose}>
                    {t("common.close")}
                  </button>
                </>
              ) : (
                <span className="eut-google-disconnect-confirm">
                  <span>{t("calendar.google.disconnectConfirm")}</span>
                  <button
                    type="button"
                    className="eut-btn-outline"
                    disabled={busy}
                    onClick={() => disconnect.mutate(undefined, { onSuccess: () => setConfirmDisconnect(false) })}
                  >
                    {disconnect.isPending ? t("common.loading") : t("calendar.google.disconnectYes")}
                  </button>
                  <button
                    type="button"
                    className="eut-btn-outline"
                    disabled={busy}
                    onClick={() => setConfirmDisconnect(false)}
                  >
                    {t("common.cancel")}
                  </button>
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="eut-google-calendar-body">
            <p className="eut-transfer-lede">{t("calendar.google.help")}</p>
            {calendars && calendars.length > 0 && (
              <div className="eut-field">
                <span className="eut-field-label">{t("calendar.calendars.eventField")}</span>
                <Select
                  className="eut-dropdown-field"
                  ariaLabel={t("calendar.calendars.eventField")}
                  value={connectSourceId}
                  options={calendars.map((calendar) => ({ value: calendar.id, label: calendar.title }))}
                  onChange={setConnectSourceId}
                />
              </div>
            )}
            {connectionResult === "connection_failed" ? (
              <p className="eut-dialog-error">{t("calendar.google.connectionFailed")}</p>
            ) : null}
            {!status.data?.configured ? <p className="eut-dialog-error">{t("calendar.google.notConfigured")}</p> : null}
            {emailPendente ? (
              <VerifyGateNote />
            ) : (
              <div className="eut-account-actions">
                <button
                  type="button"
                  className="eut-dialog-save"
                  disabled={busy || !status.data?.configured || !connectSourceId}
                  onClick={() =>
                    connect.mutate(returnTo ? { source_id: connectSourceId, return_to: returnTo } : connectSourceId)
                  }
                >
                  {connect.isPending ? t("common.loading") : t("calendar.google.connect")}
                </button>
                {/* Leaving without connecting cannot depend on the × or on Esc. */}
                <button type="button" className="eut-btn-outline" onClick={onClose}>
                  {t("common.cancel")}
                </button>
              </div>
            )}
          </div>
        )}
        {(connect.isError || disconnect.isError) && (
          <p className="eut-dialog-error" role="alert">
            {copy.requestError}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { Select } from "@/components/Select";
import { GoogleCalendarDialog } from "@/features/calendar/GoogleCalendarDialog";
import { CalendarTransferDialog } from "@/features/calendar/CalendarTransferDialog";
import { settingsCalendarsText } from "@/i18n/settingsCalendars";
import { googleCalendarSyncDate, useGoogleCalendarStatus } from "@/lib/agenda";
import { isoDay } from "@/lib/dates";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { useCreateSource, useSources } from "@/lib/sources";
import styles from "./settings-calendars.module.css";

type CalendarDialog = { kind: "google" | "import" | "export" | "subscribe"; sourceId: string };

export function SettingsCalendars() {
  const { t, i18n } = useTranslation();
  const copy = settingsCalendarsText(i18n.language);
  const queryClient = useQueryClient();
  const sources = useSources();
  const google = useGoogleCalendarStatus();
  const create = useCreateSource();
  const calendars = (sources.data ?? []).filter(
    (source) => source.type === "calendar" && !source.archived_at && source.shared_role !== "member",
  );
  const [chosenId, setChosenId] = useState("");
  const calendarId = calendars.some((calendar) => calendar.id === chosenId) ? chosenId : (calendars[0]?.id ?? "");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [createOffline, setCreateOffline] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const createRequest = useRef<{ name: string; id: string } | null>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<CalendarDialog | null>(null);
  const openDialog = (next: CalendarDialog) => {
    dialogTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog(next);
  };
  const closeDialog = () => {
    setDialog(null);
    requestAnimationFrame(() => dialogTrigger.current?.isConnected && dialogTrigger.current.focus());
  };
  const [result] = useState(() => {
    const value = new URLSearchParams(window.location.search).get("google");
    return value === "connected" || value === "connection_failed" ? value : null;
  });
  useEffect(() => {
    if (!result) return;
    void queryClient.invalidateQueries({ queryKey: ["google-calendar", "status"] });
    const url = new URL(window.location.href);
    url.searchParams.delete("google");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [queryClient, result]);
  useEffect(() => {
    if (creating) nameInput.current?.focus();
  }, [creating]);

  const createCalendar = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || create.isPending) return;
    if (!onlineManager.isOnline()) {
      setCreateOffline(true);
      return;
    }
    setCreateOffline(false);
    const title = name.trim();
    const requestId = createRequest.current?.name === title ? createRequest.current.id : crypto.randomUUID();
    createRequest.current = { name: title, id: requestId };
    try {
      const { source } = await create.mutateAsync({ type: "calendar", title, category_ids: [], request_id: requestId });
      setChosenId(source.id);
      createRequest.current = null;
      setName("");
      setCreating(false);
      newButton.current?.focus();
    } catch {
      /* Keep the name and show the mutation error beside the form. */
    }
  };
  const cancelCreate = () => {
    if (create.isPending) return;
    setCreating(false);
    create.reset();
    setCreateOffline(false);
    newButton.current?.focus();
  };
  const linkedCalendar = calendars.find((calendar) => calendar.id === google.data?.source_id);
  const lastSyncDate = googleCalendarSyncDate(google.data?.last_synced_at);
  const lastSync = lastSyncDate
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(lastSyncDate)
    : null;
  const statusUnavailable = google.isError || (google.fetchStatus === "paused" && !google.data);
  const sourcesUnavailable = sources.isError || (sources.fetchStatus === "paused" && calendars.length === 0);

  return (
    <section
      id="settings-calendars"
      className={`eut-settings-section ${styles.section}`}
      aria-labelledby="settings-calendars-title"
    >
      <div className="eut-settings-head">
        <h2 id="settings-calendars-title" className="label">
          {copy.title}
        </h2>
      </div>

      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{copy.destination}</span>
          <p className="hint">{copy.destinationHint}</p>
        </div>
        <div className={styles.controls}>
          {calendars.length > 0 && (
            <Select
              value={calendarId}
              options={calendars.map((calendar) => ({ value: calendar.id, label: displaySourceTitle(calendar, t) }))}
              onChange={setChosenId}
              ariaLabel={copy.destination}
            />
          )}
          {sources.isLoading && <span role="status">{t("common.loading")}</span>}
          <button
            ref={newButton}
            type="button"
            className="eut-btn-outline"
            aria-expanded={creating}
            aria-controls="settings-new-calendar"
            onClick={() => {
              create.reset();
              setCreateOffline(false);
              setCreating(true);
            }}
            disabled={creating || sources.isLoading}
          >
            {copy.newCalendar}
          </button>
        </div>
      </div>
      {sourcesUnavailable && (
        <div className={styles.feedback} role="alert">
          <p>{copy.sourcesError}</p>
          <button
            type="button"
            className="eut-btn-outline"
            disabled={sources.isFetching}
            onClick={() => void sources.refetch()}
          >
            {copy.retry}
          </button>
        </div>
      )}
      {!sources.isLoading && !sourcesUnavailable && calendars.length === 0 && (
        <p className="hint">{copy.noCalendars}</p>
      )}
      {creating && (
        <form id="settings-new-calendar" className={styles.create} onSubmit={createCalendar}>
          <label htmlFor="settings-calendar-name" className="name">
            {copy.name}
          </label>
          <input
            ref={nameInput}
            id="settings-calendar-name"
            className="eut-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") cancelCreate();
            }}
            maxLength={160}
            required
            disabled={create.isPending}
          />
          <div className={styles.controls}>
            <button className="eut-btn-solid" type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? t("common.loading") : copy.create}
            </button>
            <button className="eut-btn-outline" type="button" disabled={create.isPending} onClick={cancelCreate}>
              {t("common.cancel")}
            </button>
          </div>
          {(create.isError || createOffline) && (
            <p role="alert" className="eut-dialog-error">
              {copy.createError}
            </p>
          )}
        </form>
      )}

      <div className="eut-settings-row">
        <div className="key">
          <span className="name">Google Calendar</span>
          <p className="hint">
            <strong>{t("calendar.mode.twoWay")}</strong> · {copy.syncHint}
          </p>
          {!google.isPending && !statusUnavailable && (
            <p className={styles.status}>
              {google.data?.connected
                ? t("calendar.google.connectedAs", { email: google.data.email ?? "Google" })
                : copy.disconnected}
              {linkedCalendar && <span> · {displaySourceTitle(linkedCalendar, t)}</span>}
            </p>
          )}
          {google.data?.connected && (
            <p className="hint">
              {lastSync ? t("calendar.google.automatic", { date: lastSync }) : t("calendar.google.notSynced")}
            </p>
          )}
          {google.data?.needs_reconnect ? (
            <p className="eut-dialog-error">{t("calendar.google.reconnectRequired")}</p>
          ) : google.data?.error ? (
            <p className="eut-dialog-error">
              {t(google.data.has_cached_events ? "calendar.google.syncErrorCached" : "calendar.google.syncError")}
            </p>
          ) : null}
          {google.data && !google.data.configured && <p className="hint">{t("calendar.google.notConfigured")}</p>}
        </div>
        {statusUnavailable ? (
          <div className={styles.feedback}>
            <p role="alert">{copy.statusError}</p>
            <button
              type="button"
              className="eut-btn-outline"
              disabled={google.isFetching}
              onClick={() => void google.refetch()}
            >
              {copy.retry}
            </button>
          </div>
        ) : google.isPending ? (
          <span role="status">{t("common.loading")}</span>
        ) : (
          <button
            type="button"
            className="eut-btn-outline"
            disabled={!google.data?.connected && (!google.data?.configured || !calendarId)}
            onClick={() =>
              openDialog({
                kind: "google",
                sourceId: google.data?.connected ? (google.data.source_id ?? calendarId) : calendarId,
              })
            }
          >
            {google.data?.needs_reconnect
              ? t("calendar.google.reconnect")
              : google.data?.connected
                ? copy.manage
                : t("calendar.google.connect")}
          </button>
        )}
      </div>
      {result && (result === "connection_failed" || google.data?.connected) && (
        <p
          role={result === "connection_failed" ? "alert" : "status"}
          className={result === "connection_failed" ? "eut-dialog-error" : "hint"}
        >
          {result === "connection_failed" ? t("calendar.google.connectionFailed") : copy.connected}
        </p>
      )}

      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{copy.importTitle}</span>
          <p className="hint">{copy.importHint}</p>
        </div>
        <button
          type="button"
          className="eut-btn-outline"
          disabled={!calendarId}
          onClick={() => openDialog({ kind: "import", sourceId: calendarId })}
        >
          {copy.import}
        </button>
      </div>
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("calendar.subscription.title")}</span>
          <p className="hint">
            <strong>{t("calendar.subscription.badge")}</strong> · {t("calendar.subscription.homeHelp")}
          </p>
        </div>
        <button
          type="button"
          className="eut-btn-outline"
          onClick={() => openDialog({ kind: "subscribe", sourceId: calendarId })}
        >
          {t("calendar.subscription.submit")}
        </button>
      </div>
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{copy.exportTitle}</span>
          <p className="hint">{copy.exportHint}</p>
        </div>
        <button
          type="button"
          className="eut-btn-outline"
          disabled={!calendarId}
          onClick={() => openDialog({ kind: "export", sourceId: calendarId })}
        >
          {copy.export}
        </button>
      </div>

      {dialog?.kind === "google" && (
        <GoogleCalendarDialog
          sourceId={dialog.sourceId}
          calendars={calendars}
          returnTo="settings"
          onClose={closeDialog}
        />
      )}
      {dialog && dialog.kind !== "google" && (
        <CalendarTransferDialog
          sourceId={dialog.sourceId}
          calendars={calendars}
          occurrences={[]}
          rangeFrom={isoDay(new Date())}
          rangeTo={isoDay(new Date())}
          initialScreen={dialog.kind === "import" ? "home" : dialog.kind}
          onOpenGoogle={(sourceId) =>
            setDialog({ kind: "google", sourceId: google.data?.source_id ?? sourceId ?? dialog.sourceId })
          }
          onClose={closeDialog}
        />
      )}
    </section>
  );
}

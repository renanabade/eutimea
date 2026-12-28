import { saveDownload } from "@/lib/download";
// CalendarTransferDialog: "Bring from another calendar": ONE door, the origins inside.
//
// Before this was "Take events", a screen about FILE FORMAT: whoever does not know what an .ics is did not know
// that was the door. Now the first screen calls each origin by the name the person recognizes (Google, Apple,
// Outlook), and the file becomes the path for those who already know what they have in hand. The ⋯ menu stops
// growing one item per vendor.
//
// The Apple path is what changes a layperson's life: on the iPhone there is NO .ics export, so the step-by-step
// leads to iCloud's "Public Calendar" and brings it in by link. Since that link leaves the events visible to
// whoever has it, the screen ends by reminding to turn it off: convenience cannot cost privacy silently.

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import styles from "./calendar.module.css";
import { useTranslation } from "react-i18next";
import { VerifyGateNote, useEmailPendente } from "@/components/VerifyGateNote";
import type { AgendaOccurrence } from "@shared/types";
import { normalizeCalendarLink } from "@shared/calendarLink";
import {
  exportAgendaIcs,
  useFetchAgendaIcs,
  useGoogleCalendarStatus,
  useImportAgendaIcs,
  usePreviewAgendaIcs,
  useSubscribeCalendar,
  type IcsPreviewResponse,
} from "@/lib/agenda";
import { ApiError } from "@/lib/api";
import { useModalA11y } from "@/lib/useModalA11y";
import { formatCalendarShort, formatClock, formatClockRange } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { fromIso } from "@shared/occurrence";
import { Select } from "@/components/Select";
import type { SourceWithItems } from "@/lib/sources";

type Screen = "home" | "subscribe" | "apple" | "outlook" | "file" | "export";
type LinkMode = "import" | "subscribe";
type ExportScope = "all" | "range" | "selected";
const TITLE_ID = "eut-cal-transfer-title";

/** Steps per device. The key becomes `calendar.transfer.<origem>.<dispositivo>.s1…` */
const DEVICES: Record<"apple" | "outlook", readonly { key: string; steps: number }[]> = {
  apple: [
    { key: "iphone", steps: 5 },
    { key: "mac", steps: 4 },
  ],
  outlook: [
    { key: "web", steps: 5 },
    { key: "desktop", steps: 4 },
  ],
};

/** Codes the route returns become messages; what we do not know falls to the generic one. */
const LINK_ERRORS = new Set([
  "link_empty",
  "link_malformed",
  "link_too_long",
  "link_unsupported_scheme",
  "link_unsupported_host",
  "link_private",
  "link_not_found",
  "link_not_calendar",
  "link_too_large",
  "link_unreachable",
  "rate_limited",
]);

function linkErrorKey(error: unknown): string {
  const code = error instanceof ApiError ? error.message : "";
  return LINK_ERRORS.has(code) ? `calendar.transfer.linkError.${code}` : "calendar.transfer.linkError.link_unreachable";
}

export function CalendarTransferDialog({
  sourceId,
  calendars,
  occurrences,
  rangeFrom,
  rangeTo,
  onOpenGoogle,
  onClose,
  onImported,
  initialScreen = "home",
}: {
  sourceId: string;
  calendars?: SourceWithItems[];
  occurrences: AgendaOccurrence[];
  rangeFrom: string;
  rangeTo: string;
  onOpenGoogle: (sourceId?: string) => void;
  onClose: () => void;
  onImported?: (count: number) => void;
  initialScreen?: Screen;
}) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  // BRINGING a calendar from outside requires a confirmed email (the server goes out to fetch an address chosen by
  // the requester). TAKING yours out is not gated: getting your own data out of here never asks for proof.
  const emailPendente = useEmailPendente();
  const ref = useModalA11y<HTMLDivElement>(onClose);
  const fileRef = useRef<HTMLInputElement>(null);
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [device, setDevice] = useState<Record<"apple" | "outlook", string>>({ apple: "iphone", outlook: "web" });
  const [calendarId, setCalendarId] = useState(sourceId);

  // --- bring (applies to the three import origins) ---
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [link, setLink] = useState("");
  const [preview, setPreview] = useState<IcsPreviewResponse | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [conflictStrategy, setConflictStrategy] = useState<"skip" | "keep_both">("skip");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [cameFromLink, setCameFromLink] = useState(false);
  const [result, setResult] = useState<number | null>(null);
  // Subscribe (updates by itself, read-only) or import once (editable copy).
  const [linkMode, setLinkMode] = useState<LinkMode>(initialScreen === "subscribe" ? "subscribe" : "import");
  const [subscribed, setSubscribed] = useState<string | null>(null);
  const [upgradeLimit, setUpgradeLimit] = useState<number | null>(null);

  // --- take it with you ---
  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [from, setFrom] = useState(rangeFrom);
  const [to, setTo] = useState(rangeTo);
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState(false);
  const [exportError, setExportError] = useState(false);

  const google = useGoogleCalendarStatus();
  const previewFile = usePreviewAgendaIcs(calendarId);
  const fetchLink = useFetchAgendaIcs(calendarId);
  const importer = useImportAgendaIcs(calendarId);
  const subscriber = useSubscribeCalendar();

  const visibleEvents = useMemo(() => {
    const map = new Map<string, AgendaOccurrence>();
    for (const occurrence of occurrences) {
      if (occurrence.source_id === calendarId && !map.has(occurrence.event_id))
        map.set(occurrence.event_id, occurrence);
    }
    return [...map.values()];
  }, [calendarId, occurrences]);
  const [selectedExport, setSelectedExport] = useState<Set<string>>(
    () => new Set(visibleEvents.map((event) => event.event_id)),
  );
  // Depends on `visibleEvents`, not just the calendar: occurrences arrive by fetch, so switching calendar and
  // recomputing right away left the list marked with what had NOT arrived yet (empty Set, "take the selected ones"
  // was born with nothing). When repopulating as events arrive, the initial marking is always "all visible", which
  // is what the screen promises. ...but it seeds ONCE per calendar. With revalidation on focus (or with Google
  // auto-sync, which already runs), `visibleEvents` changes by itself, and repopulating on every change erased the
  // selection the person had just made in the middle of "take the selected ones".
  const semeado = useRef(false);
  useEffect(() => {
    semeado.current = false;
  }, [calendarId]);
  useEffect(() => {
    if (semeado.current || visibleEvents.length === 0) return;
    semeado.current = true;
    setSelectedExport(new Set(visibleEvents.map((event) => event.event_id)));
  }, [visibleEvents]);

  const resetImport = () => {
    setContent("");
    setFileName("");
    setLink("");
    setPreview(null);
    setSelected(new Set());
    setErrorKey(null);
    setResult(null);
    setCameFromLink(false);
    setSubscribed(null);
    setUpgradeLimit(null);
  };

  const applyPreview = (data: IcsPreviewResponse, text: string) => {
    setContent(text);
    setPreview(data);
    setErrorKey(null);
    setSelected(
      new Set(data.events.filter((item) => item.state === "ready" || item.state === "conflict").map((item) => item.id)),
    );
  };

  const readFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setFileName(file.name);
    setResult(null);
    setCameFromLink(false);
    previewFile.mutate(text, {
      onSuccess: (data) => applyPreview(data, text),
      onError: () => {
        setPreview(null);
        setErrorKey("calendar.transfer.fileError");
      },
    });
  };

  const submitLink = () => {
    // The guard lives HERE, not only in the button's `disabled`: the field's Enter calls this function directly, so
    // without this one could fire a fetch per key tap and burn the route's 6/min ceiling in a few seconds, with the
    // person thinking the link was what failed.
    if (!link.trim() || fetchLink.isPending || subscriber.isPending) return;

    // The SAME check as the server (shared/), run before leaving here: an address already known to be invalid
    // becomes a message immediately, with no network trip and without spending one of the 6 fetches per minute. The
    // server still checks on its own: this is courtesy, not trust.
    const check = normalizeCalendarLink(link);
    if (!check.ok) {
      setPreview(null);
      setCameFromLink(true);
      setErrorKey(`calendar.transfer.linkError.link_${check.error}`);
      return;
    }

    setResult(null);
    if (linkMode === "subscribe") {
      setPreview(null);
      subscriber.mutate(link, {
        onSuccess: (data) => {
          setErrorKey(null);
          setSubscribed(data.title);
        },
        onError: (error) => {
          // The premium notice appears only here, on the attempt that went past the free limit.
          if (error instanceof ApiError && error.message === "subscription_limit") {
            setUpgradeLimit(3);
            return;
          }
          setErrorKey(linkErrorKey(error));
        },
      });
      return;
    }
    fetchLink.mutate(link, {
      onSuccess: (data) => {
        setCameFromLink(true);
        setFileName("");
        applyPreview(data, data.content);
      },
      onError: (error) => {
        setPreview(null);
        setCameFromLink(true);
        setErrorKey(linkErrorKey(error));
      },
    });
  };

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const doImport = () => {
    importer.mutate(
      { content, selectedIds: [...selected], conflictStrategy },
      {
        onSuccess: (data) => {
          setResult(data.imported);
          onImported?.(data.imported);
        },
      },
    );
  };

  const doExport = async () => {
    setExporting(true);
    setExportError(false);
    setExported(false);
    try {
      const text = await exportAgendaIcs(
        calendarId,
        exportScope === "range"
          ? { scope: "range", from, to }
          : exportScope === "selected"
            ? { scope: "selected", event_ids: [...selectedExport] }
            : { scope: "all" },
      );
      await saveDownload(
        new Blob([text], { type: "text/calendar;charset=utf-8" }),
        `eutimea-agenda-${new Date().toISOString().slice(0, 10)}.ics`,
      );
      setExported(true);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  };

  const eventTime = (event: { date: string; all_day: boolean; start_time: string | null; end_time: string | null }) => {
    const day = formatCalendarShort(fromIso(event.date), i18n.language, temporal);
    if (event.all_day || !event.start_time) return `${day} · ${t("calendar.allDay")}`;
    return `${day} · ${event.end_time ? formatClockRange(event.start_time, event.end_time, i18n.language, temporal) : formatClock(event.start_time, i18n.language, temporal)}`;
  };

  // Leaving a screen resets what was done on it, in BOTH directions. Import already went back to the start; "take
  // away" kept scope and dates from a previous visit, so someone who chose a period, went back and entered again
  // found that period (from the earlier calendar) ready to download, without having asked.
  const goTo = (next: Screen) => {
    resetImport();
    setExported(false);
    setExportError(false);
    setExportScope("all");
    setFrom(rangeFrom);
    setTo(rangeTo);
    setScreen(next);
  };

  const calendarPicker = calendars && calendars.length > 0 && (
    <div className="eut-field">
      <span className="eut-field-label">{t("calendar.transfer.intoCalendar")}</span>
      <Select
        className="eut-dropdown-field"
        ariaLabel={t("calendar.transfer.intoCalendar")}
        value={calendarId}
        options={calendars.map((calendar) => ({ value: calendar.id, label: calendar.title }))}
        onChange={(value) => {
          setCalendarId(value);
          resetImport();
        }}
      />
    </div>
  );

  // The path of HOW to export from iPhone/Outlook stays visible even with the email pending: teaching costs nothing
  // and the person will need it in two minutes. What changes is only the ACTION: in place of the button (gray and
  // mute would be the "hollow button") comes the sentence that explains.
  const filePicker = emailPendente ? (
    <VerifyGateNote />
  ) : (
    <>
      <input ref={fileRef} className="eut-sr-only" type="file" accept=".ics,text/calendar" onChange={readFile} />
      <button type="button" className="eut-transfer-file" onClick={() => fileRef.current?.click()}>
        <span>{fileName || t("calendar.transfer.chooseFile")}</span>
        <span className="eut-transfer-file-action">{fileName ? t("calendar.transfer.changeFile") : "ICS"}</span>
      </button>
    </>
  );

  const linkModes = (
    <fieldset className="eut-transfer-scopes">
      <legend className="eut-sr-only">{t("calendar.subscription.modeLegend")}</legend>
      {(["subscribe", "import"] as LinkMode[]).map((mode) => (
        <label key={mode}>
          <input
            type="radio"
            name="link-mode"
            checked={linkMode === mode}
            onChange={() => {
              setLinkMode(mode);
              setErrorKey(null);
              setPreview(null);
            }}
          />
          <span>
            <strong>{t(`calendar.subscription.mode.${mode}`)}</strong>
            <small>{t(`calendar.subscription.mode.${mode}Help`)}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );

  const linkField = (
    <div className="eut-transfer-link">
      <label className="eut-field">
        <span className="eut-field-label">{t("calendar.transfer.linkLabel")}</span>
        <input
          className="eut-input"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={t(
            linkMode === "subscribe" ? "calendar.subscription.placeholder" : "calendar.transfer.linkPlaceholder",
          )}
          value={link}
          onChange={(event) => {
            setLink(event.target.value);
            setErrorKey(null);
            setUpgradeLimit(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && link.trim()) {
              event.preventDefault();
              submitLink();
            }
          }}
        />
      </label>
      {emailPendente ? (
        <VerifyGateNote />
      ) : (
        <button
          type="button"
          className="eut-dialog-save"
          disabled={!link.trim() || fetchLink.isPending || subscriber.isPending}
          onClick={submitLink}
        >
          {fetchLink.isPending || subscriber.isPending
            ? t("calendar.transfer.linkReading")
            : linkMode === "subscribe"
              ? t("calendar.subscription.submit")
              : t("calendar.transfer.linkSubmit")}
        </button>
      )}
    </div>
  );

  const subscribeResult = (
    <>
      {errorKey && <p className="eut-dialog-error">{t(errorKey)}</p>}
      {upgradeLimit !== null && (
        <div className="eut-transfer-result">
          <p>{t("calendar.subscription.limit", { count: upgradeLimit })}</p>
          <a className="eut-dialog-save" href="/settings#settings-plan">
            {t("calendar.subscription.upgrade")}
          </a>
        </div>
      )}
      {subscribed !== null && (
        <div className="eut-transfer-result">
          <p>{t("calendar.subscription.done", { name: subscribed })}</p>
          <p className="eut-transfer-privacy">{t("calendar.subscription.keepLinkOn")}</p>
          <button type="button" className="eut-dialog-save" onClick={onClose}>
            {t("calendar.close")}
          </button>
        </div>
      )}
    </>
  );

  // The step-by-step of one origin: choosing the device switches the instructions, and the end of each path is that
  // path's action: paste the link (iPhone) or choose the file.
  const steps = (origin: "apple" | "outlook") => {
    const current = device[origin]!;
    const shape = DEVICES[origin].find((item) => item.key === current)!;
    const byLink = origin === "apple" && current === "iphone";
    return (
      <div className="eut-transfer-body">
        <div className="eut-transfer-tabs" role="tablist" aria-label={t(`calendar.transfer.${origin}.title`)}>
          {DEVICES[origin].map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={current === item.key}
              className="eut-cal-view"
              data-active={current === item.key ? "1" : "0"}
              onClick={() => {
                setDevice((now) => ({ ...now, [origin]: item.key }));
                resetImport();
              }}
            >
              {t(`calendar.transfer.device.${item.key}`)}
            </button>
          ))}
        </div>

        <ol className="eut-transfer-steps">
          {Array.from({ length: shape.steps }, (_, index) => (
            <li key={index}>{t(`calendar.transfer.${origin}.${current}.s${index + 1}`)}</li>
          ))}
        </ol>
        <p className="eut-field-hint">{t(`calendar.transfer.${origin}.${current}.note`)}</p>

        {!(byLink && linkMode === "subscribe") && calendarPicker}

        {byLink ? (
          <>
            {linkModes}
            {subscribed === null && linkField}
          </>
        ) : (
          filePicker
        )}

        {byLink && linkMode === "subscribe" ? subscribeResult : reviewBlock()}
      </div>
    );
  };

  // The review is the SAME for file and link: nothing enters the agenda before the person sees it.
  const reviewBlock = () => (
    <>
      {(previewFile.isPending || fetchLink.isPending) && (
        <p className="eut-field-hint">{t("calendar.transfer.reading")}</p>
      )}
      {errorKey && <p className="eut-dialog-error">{t(errorKey)}</p>}

      {preview && result === null && (
        <>
          <p className="eut-transfer-summary">{t("calendar.transfer.found", { count: preview.events.length })}</p>
          {preview.counts.conflict > 0 && (
            <fieldset className="eut-transfer-conflicts">
              <legend>{t("calendar.transfer.conflictTitle")}</legend>
              <label>
                <input
                  type="radio"
                  name="conflict"
                  checked={conflictStrategy === "skip"}
                  onChange={() => setConflictStrategy("skip")}
                />{" "}
                {t("calendar.transfer.conflictSkip")}
              </label>
              <label>
                <input
                  type="radio"
                  name="conflict"
                  checked={conflictStrategy === "keep_both"}
                  onChange={() => setConflictStrategy("keep_both")}
                />{" "}
                {t("calendar.transfer.conflictKeep")}
              </label>
            </fieldset>
          )}
          <div className="eut-transfer-list">
            {preview.events.map((event) => {
              const disabled = event.state === "duplicate" || event.state === "unsupported";
              return (
                <label key={event.id} className="eut-transfer-row" data-disabled={disabled ? "1" : "0"}>
                  <input
                    type="checkbox"
                    checked={selected.has(event.id)}
                    disabled={disabled}
                    onChange={() => toggle(event.id)}
                  />
                  <span className="eut-transfer-row-copy">
                    <span className="eut-transfer-row-title">{event.title || t("calendar.transfer.noTitle")}</span>
                    <span className="eut-transfer-row-meta">
                      {event.date ? eventTime(event) : t("calendar.transfer.unreadable")}
                    </span>
                  </span>
                  <span className="eut-transfer-state">{t(`calendar.transfer.state.${event.state}`)}</span>
                </label>
              );
            })}
          </div>
          {importer.isError && <p className="eut-dialog-error">{t("calendar.transfer.importError")}</p>}
          <button
            type="button"
            className="eut-dialog-save"
            disabled={selected.size === 0 || importer.isPending}
            onClick={doImport}
          >
            {importer.isPending
              ? t("calendar.transfer.importing")
              : t("calendar.transfer.importSelected", { count: selected.size })}
          </button>
        </>
      )}

      {result !== null && (
        <div className="eut-transfer-result">
          <p>{t("calendar.transfer.imported", { count: result })}</p>
          {/* The public link stays on after the import. Whoever turned it on deserves to be reminded. */}
          {cameFromLink && <p className="eut-transfer-privacy">{t("calendar.transfer.apple.turnOffPublic")}</p>}
          <button type="button" className="eut-dialog-save" onClick={onClose}>
            {t("calendar.close")}
          </button>
        </div>
      )}
    </>
  );

  const googleLine = `${t("calendar.mode.twoWay")} · ${
    google.data?.connected && google.data.email
      ? t("calendar.transfer.home.googleConnected", { email: google.data.email })
      : t("calendar.transfer.home.googleHelp")
  }`;

  const home = (
    <div className="eut-transfer-body">
      <p className="eut-transfer-lede">{t("calendar.transfer.homeLede")}</p>
      {/* the notice at the DOOR: BRINGING from outside requires a confirmed email. Taking yours does not, so the
         note sits up here and "download a copy" stays free down below. Inside each origin it reappears in place
         of the ACTION, which is where the person will actually bump into it. */}
      {emailPendente ? <VerifyGateNote /> : null}
      <div className="eut-transfer-origins">
        <button type="button" className="eut-transfer-origin" onClick={() => onOpenGoogle(calendarId)}>
          <span className="eut-transfer-origin-copy">
            <span className="eut-transfer-origin-title">{t("calendar.transfer.home.googleTitle")}</span>
            <span className="eut-transfer-origin-help">{googleLine}</span>
          </span>
          <span aria-hidden="true" className="eut-transfer-origin-go">
            ›
          </span>
        </button>
        <button
          type="button"
          className="eut-transfer-origin"
          onClick={() => {
            goTo("subscribe");
            setLinkMode("subscribe");
          }}
        >
          <span className="eut-transfer-origin-copy">
            <span className="eut-transfer-origin-title">{t("calendar.subscription.title")}</span>
            <span className="eut-transfer-origin-help">{t("calendar.subscription.homeHelp")}</span>
          </span>
          <span aria-hidden="true" className="eut-transfer-origin-go">
            ›
          </span>
        </button>
        {(["apple", "outlook", "file"] as const).map((origin) => (
          <button key={origin} type="button" className="eut-transfer-origin" onClick={() => goTo(origin)}>
            <span className="eut-transfer-origin-copy">
              <span className="eut-transfer-origin-title">{t(`calendar.transfer.home.${origin}Title`)}</span>
              <span className="eut-transfer-origin-help">{t(`calendar.transfer.home.${origin}Help`)}</span>
            </span>
            <span aria-hidden="true" className="eut-transfer-origin-go">
              ›
            </span>
          </button>
        ))}
      </div>
      <button type="button" className="eut-transfer-quiet" onClick={() => goTo("export")}>
        {t("calendar.transfer.home.export")}
      </button>
    </div>
  );

  const exportBody = (
    <div className="eut-transfer-body">
      <p className="eut-transfer-lede">{t("calendar.transfer.exportHelp")}</p>
      {calendarPicker}
      <fieldset className="eut-transfer-scopes">
        <legend className="eut-sr-only">{t("calendar.transfer.exportScope")}</legend>
        {(["all", "range", "selected"] as ExportScope[]).map((scope) => (
          <label key={scope} data-disabled={scope === "selected" && visibleEvents.length === 0 ? "1" : "0"}>
            <input
              type="radio"
              name="export-scope"
              checked={exportScope === scope}
              disabled={scope === "selected" && visibleEvents.length === 0}
              onChange={() => setExportScope(scope)}
            />
            <span>
              <strong>{t(`calendar.transfer.export.${scope}`)}</strong>
              <small>{t(`calendar.transfer.export.${scope}Help`)}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {exportScope === "range" && (
        <div className="eut-field-row">
          <label className="eut-field">
            <span className="eut-field-label">{t("calendar.transfer.from")}</span>
            <input className="eut-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="eut-field">
            <span className="eut-field-label">{t("calendar.transfer.to")}</span>
            <input className="eut-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      )}
      {exportScope === "selected" && (
        <div className="eut-transfer-list">
          {visibleEvents.map((event) => (
            <label key={event.event_id} className="eut-transfer-row">
              <input
                type="checkbox"
                checked={selectedExport.has(event.event_id)}
                onChange={() =>
                  setSelectedExport((current) => {
                    const next = new Set(current);
                    if (next.has(event.event_id)) next.delete(event.event_id);
                    else next.add(event.event_id);
                    return next;
                  })
                }
              />
              <span className="eut-transfer-row-copy">
                <span className="eut-transfer-row-title">{event.title}</span>
                <span className="eut-transfer-row-meta">{eventTime(event)}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      {exportError && <p className="eut-dialog-error">{t("calendar.transfer.exportError")}</p>}
      {exported && <p className="eut-transfer-success">{t("calendar.transfer.exported")}</p>}
      <button
        type="button"
        className="eut-dialog-save"
        disabled={
          exporting ||
          (exportScope === "range" && (!from || !to || from > to)) ||
          (exportScope === "selected" && selectedExport.size === 0)
        }
        onClick={doExport}
      >
        {exporting ? t("calendar.transfer.preparing") : t("calendar.transfer.download")}
      </button>
    </div>
  );

  const subscribeBody = (
    <div className="eut-transfer-body">
      <p className="eut-transfer-lede">{t("calendar.subscription.lede")}</p>
      <ul className="eut-transfer-steps">
        <li>{t("calendar.subscription.where.google")}</li>
        <li>{t("calendar.subscription.where.outlook")}</li>
        <li>{t("calendar.subscription.where.icloud")}</li>
      </ul>
      {subscribed === null && linkField}
      {subscribeResult}
    </div>
  );

  const fileOnly = (
    <div className="eut-transfer-body">
      <p className="eut-transfer-lede">{t("calendar.transfer.importHelp")}</p>
      {calendarPicker}
      {filePicker}
      {reviewBlock()}
    </div>
  );

  const titles: Record<Screen, string> = {
    home: t("calendar.transfer.title"),
    subscribe: t("calendar.subscription.title"),
    apple: t("calendar.transfer.apple.title"),
    outlook: t("calendar.transfer.outlook.title"),
    file: t("calendar.transfer.home.fileTitle"),
    export: t("calendar.transfer.home.export"),
  };

  return createPortal(
    <div className={`${styles.page} eut-dialog-backdrop`} onClick={onClose}>
      <div
        ref={ref}
        className="eut-dialog eut-transfer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {screen !== "home" && (
          <button type="button" className="eut-transfer-back" onClick={() => goTo("home")}>
            <span aria-hidden="true">‹</span> {t("calendar.transfer.back")}
          </button>
        )}
        <div className="eut-cal-day-head">
          <h2 id={TITLE_ID} className="eut-dialog-title">
            {titles[screen]}
          </h2>
          <button type="button" className="eut-cal-dayclose" aria-label={t("calendar.close")} onClick={onClose}>
            ×
          </button>
        </div>

        {screen === "home"
          ? home
          : screen === "subscribe"
            ? subscribeBody
            : screen === "export"
              ? exportBody
              : screen === "file"
                ? fileOnly
                : steps(screen)}
      </div>
    </div>,
    document.body,
  );
}

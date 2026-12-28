// src/features/calendar/EventDialog.tsx — criar/editar evento da agenda, com recorrência e
// escopo de exceção ("este dia" vs "a série"). Marcação de conclusão da ocorrência aqui também.

import { displaySourceTitle } from "@/lib/sourceTitle";
import { CalendarOverlay } from "./CalendarOverlay";
import { Select } from "@/components/Select";
import { LocalDateInput, LocalTimeInput } from "@/components/LocalDateInput";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./calendar.module.css";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import type { AgendaOccurrence } from "@shared/types";
import type { RecurrenceInput } from "@shared/schemas";
import { useCreateEvent, useUpdateEvent, useDeleteEvent, useCreateException, useDeleteException } from "@/lib/agenda";
import { useToggleCompletion, useDoneKeys } from "@/lib/completion";
import { useModalA11y } from "@/lib/useModalA11y";
import { ApiError } from "@/lib/api";
import { useMembers } from "@/lib/share";
import type { SourceWithItems } from "@/lib/sources";
import { useSources } from "@/lib/sources";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import { weekdayOrderFrom } from "@shared/weekStart";
import { useWeekStart } from "./useWeekStart";
import { askForRemindersAfterTimedSave } from "@/lib/nativeNotificationsBridge";
import { isEmptyRange } from "@shared/eventTime";
import { buildRecurrenceDraft } from "./recurrenceDraft";

export type DialogState =
  | { mode: "create"; date: string; startTime?: string; endTime?: string; kind?: "event" | "birthday" }
  | { mode: "edit"; occ: AgendaOccurrence };

type Freq = "none" | "daily" | "weekly" | "monthly" | "yearly";
type Scope = "occurrence" | "series";

/** Alinhado a `createEventSchema.title` em shared/schemas.ts. */
const EVENT_TITLE_MAX = 200;

// Códigos que o worker/agenda devolve (schema.superRefine + rotas) → linha calma sob o form.
// Tudo que não estiver aqui (incl. falha de rede) cai na mensagem genérica, sem bronca.
const KNOWN_AGENDA_ERR = new Set([
  // `end_before_start` morreu: fim menor que início virou evento atravessando a meia-noite, não
  // erro. Sobrou `empty_range`, que é começo e fim na MESMA hora — aí não há evento nenhum.
  "empty_range",
  "until_before_start",
  "invalid_date",
  "invalid_time",
  "limit_reached",
  "not_found",
  "invalid_task_source",
  "title_too_long",
]);
function agendaErrKey(e: unknown): string {
  const code = e instanceof ApiError ? e.message : "";
  return KNOWN_AGENDA_ERR.has(code) ? `calendar.err.${code}` : "calendar.err.generic";
}

const TONES = ["tranquilo", "leve", "foco", "urgente", "livre"] as const; /* v4 R4c: o tom livre entra */
const weekdayFromIso = (iso: string) => new Date(`${iso}T12:00:00`).getDay();

export function EventDialog({
  sourceId,
  calendars,
  shared,
  state,
  onClose,
  returnFocus,
}: {
  sourceId: string;
  calendars?: SourceWithItems[];
  shared: boolean;
  state: DialogState;
  onClose: () => void;
  returnFocus?: HTMLElement | null;
}) {
  const { t, i18n } = useTranslation();
  const deviceTimeZone = useAccountTimeZone();
  const weekStart = useWeekStart();
  const [calendarId, setCalendarId] = useState(state.mode === "edit" ? state.occ.source_id : sourceId);
  const mutationSourceId = state.mode === "edit" ? state.occ.source_id : calendarId;
  const createEvent = useCreateEvent();
  const updateEvent = useUpdateEvent();
  const deleteEvent = useDeleteEvent();
  const createException = useCreateException();
  const deleteException = useDeleteException();
  const toggle = useToggleCompletion("");
  const { data: doneKeys } = useDoneKeys("");
  const allSources = useSources();
  const selectedCalendar = calendars?.find((calendar) => calendar.id === mutationSourceId);
  const isShared = selectedCalendar ? !!selectedCalendar.shared_role : shared;
  const members = useMembers(mutationSourceId, isShared, "calendar");

  // Confirmação contextual estável; Desfazer apenas quando restaura a mesma identidade.
  const [confirmDel, setConfirmDel] = useState(false);
  const [undo, setUndo] = useState<null | (() => Promise<void>)>(null);

  // Um 400 do worker (ex.: end_before_start) não pode deixar o diálogo mudo: vira uma LINHA
  // CALMA de texto sob o form. Informação, não bronca.
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // diálogo modal acessível (E18/T8): Esc fecha, foco preso, foco volta ao gatilho ao fechar.
  // `phase` re-entra o foco quando o conteúdo vira a barra "apagado — desfazer".

  const editing = state.mode === "edit";
  const occ = editing ? state.occ : null;
  const eventKind = editing ? (occ?.event_kind ?? "event") : (state.kind ?? "event");
  const birthday = eventKind === "birthday";
  const baseRule = (occ?.recurrence as RecurrenceInput | null) ?? null;
  const isRecurring = !!baseRule;

  const [title, setTitle] = useState(occ?.title ?? "");
  const titleRef = useRef<HTMLInputElement>(null);
  const [date, setDate] = useState(state.mode === "create" ? state.date : occ!.date);
  // Ao editar, `date` começa como a data DA OCORRÊNCIA (não do mestre). Só mandamos `date` num
  // PATCH de série se o usuário mexeu no campo — senão o início da série mudaria e o passado sumiria.
  const [dateDirty, setDateDirty] = useState(false);
  const [allDay, setAllDay] = useState(birthday || (occ?.all_day ?? false));
  const [startTime, setStartTime] = useState(occ?.start_time ?? (state.mode === "create" ? state.startTime : "") ?? "");
  const [endTime, setEndTime] = useState(occ?.end_time ?? (state.mode === "create" ? state.endTime : "") ?? "");
  const [tone, setTone] = useState<string | null>(occ?.tone ?? null);
  const [location, setLocation] = useState(occ?.location ?? "");
  const [taskSourceId, setTaskSourceId] = useState(occ?.task_source_id ?? "");
  // lembrete por e-mail desligado na UI; mantém o valor existente para compatibilidade
  const remindDays: 0 | 1 | 2 | null = occ?.remind_days ?? null;

  const [freq, setFreq] = useState<Freq>(baseRule?.freq ?? "none");
  const [interval, setInterval] = useState(baseRule?.interval ?? 1);
  const [byDays, setByDays] = useState<number[]>(baseRule?.byDays ?? []);
  const [until, setUntil] = useState(baseRule?.until ?? "");
  // O dia do evento acompanha a data do formulário. Um único dia marcado se move com ela;
  // vários dias só ganham o dia novo, sem apagar os outros.
  useEffect(() => {
    if (freq !== "weekly" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const dow = weekdayFromIso(date);
    setByDays((prev) => {
      if (prev.length <= 1) return [dow];
      return prev.includes(dow) ? prev : [...prev, dow];
    });
  }, [date, freq]);
  const [birthMonth, setBirthMonth] = useState(Number(date.slice(5, 7)) || 1);
  const [birthDay, setBirthDay] = useState(Number(date.slice(8, 10)) || 1);
  const [birthYear, setBirthYear] = useState(occ?.birth_year ? String(occ.birth_year) : "");
  const [assignee, setAssignee] = useState(occ?.assignee_id ?? "");
  const calendarOwnerId = (allSources.data ?? []).find((source) => source.id === calendarId)?.user_id;
  const taskSources = useMemo(
    () =>
      (allSources.data ?? []).filter(
        (source) => source.type === "tasks" && (!calendarOwnerId || source.user_id === calendarOwnerId),
      ),
    [allSources.data, calendarOwnerId],
  );
  const monthOptions = useMemo(
    () =>
      Array.from({ length: 12 }, (_, index) => ({
        value: String(index + 1),
        label: new Intl.DateTimeFormat(i18n.language, { month: "long", timeZone: "UTC" }).format(
          new Date(Date.UTC(2024, index, 1)),
        ),
      })),
    [i18n.language],
  );

  // escopo só importa ao editar uma série recorrente
  // padrão seguro = "só este dia": editar a série inteira é escolha explícita (v4 R4a)
  const [scope, setScope] = useState<Scope>(birthday ? "series" : "occurrence");
  const [deleteScope, setDeleteScope] = useState<Scope>("occurrence");

  const buildRecurrence = () => buildRecurrenceDraft({ birthday, freq, interval, byDays, until }, baseRule);

  const birthdayDate = (): string => {
    let year = Number(date.slice(0, 4)) || new Date().getFullYear();
    // 29/fev precisa de um ano-base em que a data exista; o ano real continua separado e opcional.
    if (birthMonth === 2 && birthDay === 29) while (year % 4 !== 0 || (year % 100 === 0 && year % 400 !== 0)) year--;
    return `${year}-${String(birthMonth).padStart(2, "0")}-${String(birthDay).padStart(2, "0")}`;
  };

  const done = occ ? (doneKeys?.has(occ.source_key) ?? false) : false;

  const save = async () => {
    // Sem título não há evento. No Android o foco automático não abre o teclado, então o botão
    // não fica mudo: leva ao campo (o toque abre o teclado) e diz o que falta.
    if (!title.trim()) {
      setErrMsg(t(birthday ? "calendar.birthday.personMissing" : "calendar.titleMissing"));
      titleRef.current?.focus();
      return;
    }
    if (title.trim().length > EVENT_TITLE_MAX) {
      setErrMsg(t("calendar.err.title_too_long", { max: EVENT_TITLE_MAX }));
      titleRef.current?.focus();
      return;
    }
    // Duração zero continua inválida; fim antes do início é virada da meia-noite (permitido).
    if (!birthday && !allDay && isEmptyRange(startTime || null, endTime || null)) {
      setErrMsg(t("calendar.err.empty_range"));
      return;
    }
    setErrMsg(null);
    const payloadCommon = {
      title: title.trim(),
      event_kind: eventKind,
      birth_year: birthday && birthYear ? Number(birthYear) : null,
      all_day: birthday || allDay,
      start_time: birthday || allDay ? null : startTime || null,
      end_time: birthday || allDay ? null : endTime || null,
      tone: birthday ? null : tone,
      location: birthday ? null : location.trim() || null,
      // Novo evento com hora nasce ancorado no fuso da conta. Ao editar, preserva o fuso em
      // que a hora foi escrita; evento legado só ganha semântica nova após uma edição explícita.
      time_zone: birthday || allDay ? null : (occ?.time_zone ?? deviceTimeZone ?? null),
    };
    const eventDate = birthday ? birthdayDate() : date;

    try {
      if (state.mode === "create") {
        await createEvent.mutateAsync({
          source_id: calendarId,
          date: eventDate,
          recurrence: buildRecurrence(),
          assignee_id: isShared ? assignee || null : undefined,
          // o lembrete acompanha a recorrência: os dois são da SÉRIE, e nenhum dos dois entra
          // no payload de exceção (o "só este dia" não guarda propriedade de série).
          remind_days: remindDays,
          task_source_id: birthday ? null : taskSourceId || null,
          ...payloadCommon,
        });
      } else if (isRecurring && scope === "occurrence") {
        // modifica só este dia via exceção (overrides). A data nova também é deste dia: a
        // exceção continua no dia que a regra gerou e a ocorrência aparece no novo.
        const originalDate = occ!.original_date ?? occ!.date;
        await createException.mutateAsync({
          series_id: occ!.series_id,
          original_date: originalDate,
          action: "modify",
          payload: { ...payloadCommon, ...(eventDate !== originalDate ? { date: eventDate } : {}) },
        });
      } else {
        // série inteira (ou evento único). Numa série recorrente, `date` só vai se o usuário editou o
        // campo; num evento único, date === data do mestre, então mandar é inofensivo.
        await updateEvent.mutateAsync({
          id: occ!.event_id,
          ...(isRecurring && !dateDirty ? {} : { date: eventDate }),
          recurrence: buildRecurrence(),
          remind_days: remindDays,
          assignee_id: isShared ? assignee || null : undefined,
          task_source_id: birthday ? null : taskSourceId || null,
          ...payloadCommon,
        });
      }
      onClose();
      askForRemindersAfterTimedSave();
    } catch (e) {
      // erro do worker → o diálogo FICA aberto com o que a pessoa digitou + a linha calma.
      setErrMsg(t(agendaErrKey(e)));
    }
  };

  const remove = async () => {
    if (!occ) return;
    setErrMsg(null);
    try {
      if (isRecurring && deleteScope === "occurrence") {
        // cancela só esta ocorrência; Desfazer = remover a exceção (restauração PERFEITA, barata).
        await createException.mutateAsync({
          series_id: occ.series_id,
          original_date: occ.original_date ?? occ.date,
          action: "cancel",
        });
        // Removing a cancel exception cannot restore a previous modify override.
        if (occ.modified) onClose();
        else {
          setConfirmDel(false);
          setUndo(() => async () => {
            await deleteException.mutateAsync({
              series_id: occ.series_id,
              original_date: occ.original_date ?? occ.date,
            });
          });
        }
      } else if (isRecurring) {
        // apagar a SÉRIE inteira: recriar sem perda (id/exceções) não é barato → sem Desfazer, o
        // guarda de 2 toques basta. Fecha após apagar.
        await deleteEvent.mutateAsync(occ.event_id);
        onClose();
      } else {
        // Re-creation would allocate a new ID and lose completion/link identity.
        await deleteEvent.mutateAsync(occ.event_id);
        onClose();
      }
    } catch (e) {
      // falha ao apagar/cancelar → diálogo segue aberto com a linha calma, sem barra de Desfazer.
      setErrMsg(t(agendaErrKey(e)));
    }
  };

  const busy =
    createEvent.isPending ||
    updateEvent.isPending ||
    deleteEvent.isPending ||
    createException.isPending ||
    deleteException.isPending;

  const draft = JSON.stringify([
    calendarId,
    title,
    date,
    allDay,
    startTime,
    endTime,
    tone,
    location,
    taskSourceId,
    remindDays,
    freq,
    interval,
    byDays,
    until,
    birthMonth,
    birthDay,
    birthYear,
    assignee,
  ]);
  const initialDraft = useRef(draft);
  const [discard, setDiscard] = useState(false);
  const requestClose = () => {
    if (busy) return;
    if (undo) {
      setUndo(null);
      onClose();
      return;
    }
    if (initialDraft.current !== draft) setDiscard(true);
    else onClose();
  };
  const dialogRef = useModalA11y<HTMLDivElement>(
    requestClose,
    undo ? "undo" : "form",
    !discard && !confirmDel && !undo,
  );
  useEffect(() => {
    if (!returnFocus) return;
    // The previous details overlay restores its trigger during passive unmount.
    // Enter the editor afterwards, and retain the stable grid trigger for final close.
    dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
    return () => {
      if (returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, [returnFocus]);
  // Cancelamento reversível: toast com Desfazer (sem modal bloqueando a grade).
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => {
      setUndo(null);
      onClose();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [undo, onClose]);
  const deleteLabel =
    isRecurring && deleteScope === "occurrence" ? t("calendar.cancelDay") : t("calendar.deleteEventAction");

  if (discard)
    return (
      <CalendarOverlay title={t("calendar.discardTitle")} alert onClose={() => setDiscard(false)}>
        <p>{title}</p>
        <div className="eut-cal-confirm-actions">
          <button type="button" onClick={() => setDiscard(false)}>
            {t("calendar.keepEditing")}
          </button>
          <button type="button" onClick={onClose}>
            {t("calendar.discardAction")}
          </button>
        </div>
      </CalendarOverlay>
    );
  if (confirmDel)
    return (
      <CalendarOverlay
        title={t("calendar.deleteEventAction")}
        alert
        onClose={() => {
          if (!busy) setConfirmDel(false);
        }}
      >
        <p className="eut-cal-confirm-name">{occ?.title}</p>
        {isRecurring && (
          <fieldset className="eut-cal-delete-scope">
            <legend>{t("calendar.applyTo")}</legend>
            <label>
              <input
                type="radio"
                name="delete-scope"
                checked={deleteScope === "occurrence"}
                onChange={() => setDeleteScope("occurrence")}
              />
              {t("calendar.thisDay")}
            </label>
            <label>
              <input
                type="radio"
                name="delete-scope"
                checked={deleteScope === "series"}
                onChange={() => setDeleteScope("series")}
              />
              {t("calendar.wholeSeries")}
            </label>
          </fieldset>
        )}
        <p>
          {isRecurring
            ? t(
                deleteScope === "occurrence"
                  ? occ?.modified
                    ? "calendar.confirmCancelDayPermanent"
                    : "calendar.confirmCancelDay"
                  : "calendar.confirmDeleteSeries",
              )
            : t("calendar.confirmDelete")}
        </p>
        {errMsg && <p role="status">{errMsg}</p>}
        <div className="eut-cal-confirm-actions">
          <button type="button" disabled={busy} onClick={() => setConfirmDel(false)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void remove();
            }}
          >
            {deleteLabel}
          </button>
        </div>
      </CalendarOverlay>
    );

  if (undo) {
    return createPortal(
      <div className={`${styles.page} eut-cal-undo-toast`} role="status">
        <p className="eut-cal-undo-toast-text">{t("calendar.deleted")}</p>
        {errMsg && (
          <p className="eut-cal-undo-toast-err" role="status">
            {errMsg}
          </p>
        )}
        <button
          type="button"
          className="eut-cal-undo-toast-undo"
          onClick={async () => {
            setErrMsg(null);
            try {
              await undo();
              setUndo(null);
              onClose();
            } catch (e) {
              setErrMsg(t(agendaErrKey(e)));
            }
          }}
        >
          {t("calendar.undo")}
        </button>
        <button
          type="button"
          className="eut-cal-undo-toast-close"
          aria-label={t("common.close")}
          onClick={() => {
            setUndo(null);
            onClose();
          }}
        >
          ×
        </button>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div className={`${styles.page} eut-dialog-backdrop`} onClick={requestClose}>
      <div
        ref={dialogRef}
        className="eut-dialog eut-event-editor"
        role="dialog"
        aria-modal="true"
        aria-labelledby="eut-dialog-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div id="eut-dialog-title" className="eut-dialog-title">
          {birthday
            ? editing
              ? t("calendar.birthday.edit")
              : t("calendar.birthday.new")
            : editing
              ? t("calendar.editEvent")
              : t("calendar.newEvent")}
        </div>

        {/* marcar feito (só ao editar uma ocorrência concreta) */}
        {occ && !birthday && (
          <button
            type="button"
            className="eut-dialog-done"
            data-done={done ? "1" : "0"}
            onClick={() => toggle.mutate({ source_key: occ.source_key, done: !done })}
          >
            <span>{done ? "✓" : "○"}</span>
            {done ? t("calendar.markedDone") : t("calendar.markDone")}
          </button>
        )}

        {/* AG9: <form> de verdade — Enter em qualquer campo salva (o try/catch de `save` segue
            intacto; só troca de "onClick" pra "onSubmit", com preventDefault pra não recarregar). */}
        <form
          className="eut-dialog-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {/* `<label>` e não `<div>`: o rótulo é um <span> solto, então sem o label envolvendo o
            campo a data e as horas chegavam ao leitor de tela como "textbox" e mais nada (as
            de texto se salvavam pelo placeholder). Só os campos NATIVOS viram label — o
            <Select> é botão, que label não nomeia, e já leva o seu ariaLabel. */}
          <label className="eut-field">
            <span className="eut-field-label">
              {birthday ? t("calendar.birthday.person") : t("calendar.fieldTitle")}
            </span>
            <input
              ref={titleRef}
              autoFocus
              className="eut-input"
              value={title}
              maxLength={EVENT_TITLE_MAX}
              onChange={(e) => {
                setTitle(e.target.value);
                if (errMsg) setErrMsg(null);
              }}
              placeholder={birthday ? t("calendar.birthday.personPlaceholder") : t("calendar.fieldTitle")}
            />
          </label>

          {state.mode === "create" && calendars && calendars.length > 1 && (
            <div className="eut-field">
              <span className="eut-field-label">{t("calendar.calendars.eventField")}</span>
              <Select
                className="eut-dropdown-field"
                ariaLabel={t("calendar.calendars.eventField")}
                value={calendarId}
                options={calendars.map((calendar) => ({ value: calendar.id, label: calendar.title }))}
                onChange={setCalendarId}
              />
            </div>
          )}

          {birthday ? (
            <div className="eut-field-row eut-birthday-date">
              <div className="eut-field">
                <span className="eut-field-label">{t("calendar.birthday.month")}</span>
                <Select
                  className="eut-dropdown-field"
                  ariaLabel={t("calendar.birthday.month")}
                  value={String(birthMonth)}
                  options={monthOptions}
                  onChange={(value) => {
                    setBirthMonth(Number(value));
                    setDateDirty(true);
                  }}
                />
              </div>
              <label className="eut-field eut-birthday-day">
                <span className="eut-field-label">{t("calendar.birthday.day")}</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  className="eut-input"
                  value={birthDay}
                  onChange={(e) => {
                    setBirthDay(Number(e.target.value));
                    setDateDirty(true);
                  }}
                />
              </label>
              <label className="eut-field eut-birthday-year">
                <span className="eut-field-label">{t("calendar.birthday.year")}</span>
                <input
                  type="number"
                  min={1800}
                  max={new Date().getFullYear()}
                  className="eut-input"
                  value={birthYear}
                  placeholder={t("calendar.birthday.optional")}
                  onChange={(e) => setBirthYear(e.target.value)}
                />
              </label>
            </div>
          ) : (
            <div className="eut-field-row">
              <label className="eut-field">
                <span className="eut-field-label">{t("calendar.fieldDate")}</span>
                <LocalDateInput
                  className="eut-input"
                  value={date}
                  onChange={(value) => {
                    setDate(value);
                    setDateDirty(true);
                  }}
                />
              </label>
            </div>
          )}

          {!birthday && (
            <label className="eut-checkrow">
              <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
              {t("calendar.allDay")}
            </label>
          )}

          {!birthday && !allDay && (
            <>
              <div className="eut-field-row">
                <label className="eut-field">
                  <span className="eut-field-label">{t("calendar.start")}</span>
                  <LocalTimeInput className="eut-input" value={startTime} onChange={setStartTime} />
                </label>
                <label className="eut-field">
                  <span className="eut-field-label">{t("calendar.end")}</span>
                  <LocalTimeInput className="eut-input" value={endTime} onChange={setEndTime} />
                </label>
              </div>
              {(occ?.time_zone ?? deviceTimeZone) && (
                <span className="eut-field-hint">
                  {t("calendar.timeZoneHint", { zone: occ?.time_zone ?? deviceTimeZone })}
                </span>
              )}
            </>
          )}

          {!birthday && (
            <label className="eut-field">
              <span className="eut-field-label">{t("calendar.location")}</span>
              <input
                className="eut-input"
                value={location}
                maxLength={240}
                onChange={(e) => setLocation(e.target.value)}
                placeholder={t("calendar.locationPlaceholder")}
              />
            </label>
          )}

          {!birthday && !(isRecurring && scope === "occurrence") && (
            <>
              <div className="eut-field">
                <span className="eut-field-label">{t("calendar.repeat")}</span>
                <Select
                  className="eut-dropdown-field"
                  ariaLabel={t("calendar.repeat")}
                  value={freq}
                  options={[
                    { value: "none", label: t("calendar.freq.none") },
                    { value: "daily", label: t("calendar.freq.daily") },
                    { value: "weekly", label: t("calendar.freq.weekly") },
                    { value: "monthly", label: t("calendar.freq.monthly") },
                    { value: "yearly", label: t("calendar.freq.yearly") },
                  ]}
                  onChange={(v) => {
                    const next = v as Freq;
                    setFreq(next);
                    if (next === "weekly") {
                      const dow = weekdayFromIso(date);
                      setByDays((prev) => (prev.length === 0 ? [dow] : prev.includes(dow) ? prev : [dow, ...prev]));
                    }
                  }}
                />
              </div>

              {freq !== "none" && (
                <div className="eut-field-row">
                  <div className="eut-field">
                    <span className="eut-field-label">{t("calendar.every")}</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      className="eut-input"
                      value={interval}
                      onChange={(e) => setInterval(Math.max(1, Number(e.target.value)))}
                    />
                  </div>
                  <div className="eut-field">
                    <span className="eut-field-label">{t("calendar.until")}</span>
                    <LocalDateInput className="eut-input" value={until} onChange={setUntil} />
                    <span className="eut-field-hint">{t("calendar.untilOptional")}</span>
                  </div>
                </div>
              )}

              {freq === "weekly" && (
                <div className="eut-field">
                  <span className="eut-field-label">{t("calendar.onDays")}</span>
                  <span className="eut-field-hint">{t("calendar.onDaysHint")}</span>
                  <div className="eut-byday">
                    {weekdayOrderFrom(weekStart).map((d) => (
                      <button
                        key={d}
                        type="button"
                        className="eut-byday-btn"
                        data-active={byDays.includes(d) ? "1" : "0"}
                        aria-pressed={byDays.includes(d)}
                        onClick={() =>
                          setByDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]))
                        }
                      >
                        {t(`calendar.weekdayShort.${d}`)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          <details className="eut-cal-event-extras">
            <summary>{t("calendar.extraOptions")}</summary>
            {!birthday && taskSourceId && (
              <Link className="eut-event-task-link" to="/source/$sourceId" params={{ sourceId: taskSourceId }}>
                {t("calendar.taskListOpen")}
              </Link>
            )}

            {!birthday && !(isRecurring && scope === "occurrence") && (
              <div className="eut-field">
                <span className="eut-field-label">{t("calendar.taskList")}</span>
                <Select
                  className="eut-dropdown-field"
                  ariaLabel={t("calendar.taskList")}
                  value={taskSourceId}
                  options={[
                    { value: "", label: t("calendar.taskListNone") },
                    ...taskSources.map((source) => ({ value: source.id, label: displaySourceTitle(source, t) })),
                  ]}
                  onChange={setTaskSourceId}
                />
                {taskSources.length === 0 && <span className="eut-field-hint">{t("calendar.taskListHint")}</span>}
              </div>
            )}

            {/* v4 R4c: o nome acompanha a cor — o olho lê, não só o aria-label */}
            {!birthday && (
              <div className="eut-field">
                <span className="eut-field-label">{t("calendar.tone")}</span>
                <span className="eut-field-hint">{t("help.tone")}</span>
                <div className="eut-tone-picker">
                  <button
                    type="button"
                    className="eut-tone-dot eut-tone-dot--none"
                    data-active={tone === null ? "1" : "0"}
                    onClick={() => setTone(null)}
                    title={t("calendar.tone.none")}
                    aria-label={t("calendar.tone.none")}
                  />
                  {TONES.map((tn) => (
                    <button
                      key={tn}
                      type="button"
                      className="eut-tone-dot"
                      data-active={tone === tn ? "1" : "0"}
                      style={{ color: `var(--tone-${tn})` }}
                      onClick={() => setTone(tn)}
                      title={t(`calendar.tone.${tn}`)}
                      aria-label={t(`calendar.tone.${tn}`)}
                    />
                  ))}
                  <span className="eut-tone-name">{tone ? t(`calendar.tone.${tone}`) : t("calendar.tone.none")}</span>
                </div>
              </div>
            )}

            {isShared && !(isRecurring && scope === "occurrence") && (
              <div className="eut-field">
                <span className="eut-field-label">{t("share.assignee.label")}</span>
                <Select
                  className="eut-dropdown-field"
                  ariaLabel={t("share.assignee.label")}
                  value={assignee}
                  options={[
                    { value: "", label: t("share.assignee.none") },
                    ...(members.data ?? []).map((member) => ({
                      value: member.user_id,
                      label: member.name || t("share.someone"),
                    })),
                  ]}
                  onChange={setAssignee}
                />
              </div>
            )}
          </details>

          {/* escopo este-dia vs série (só ao editar série recorrente).
            v4 R4a: moldura no tom do evento — a escolha pertence a ELE. */}
          {editing && isRecurring && !birthday && (
            <div
              className="eut-field eut-scope-box"
              style={
                tone
                  ? {
                      background: `var(--tone-${tone}-bg)`,
                      borderColor: `var(--tone-${tone}-br)`,
                    }
                  : undefined
              }
            >
              <span className="eut-field-label">{t("calendar.applyTo")}</span>
              <div className="eut-scope">
                <button
                  type="button"
                  className="eut-scope-btn"
                  data-active={scope === "occurrence" ? "1" : "0"}
                  onClick={() => setScope("occurrence")}
                >
                  {t("calendar.thisDay")}
                </button>
                <button
                  type="button"
                  className="eut-scope-btn"
                  data-active={scope === "series" ? "1" : "0"}
                  onClick={() => setScope("series")}
                >
                  {t("calendar.wholeSeries")}
                </button>
              </div>
            </div>
          )}

          {/* linha calma sob o form: erro do worker vira informação, nunca bronca (sem vermelho) */}
          {errMsg && (
            <p className="eut-dialog-error" role="status">
              {errMsg}
            </p>
          )}

          <div className="eut-dialog-actions">
            <button type="submit" className="eut-dialog-save" disabled={busy}>
              {t("calendar.save")}
            </button>
            {editing && (
              <button
                type="button"
                className="eut-dialog-delete"
                onClick={() => {
                  setDeleteScope("occurrence");
                  setConfirmDel(true);
                }}
              >
                {t("calendar.deleteEventAction")}
              </button>
            )}
            <button type="button" className="eut-dialog-cancel" onClick={requestClose}>
              {t("calendar.close")}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

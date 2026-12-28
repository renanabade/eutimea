import { useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  cycleDayFromWeekday,
  readTimetable,
  timetableCycleDays,
  timetableSlotCycleDay,
  timetableCycleAnchor,
  timetableOnCycleDay,
  TIMETABLE_CYCLE_OPTIONS,
  TIMETABLE_MOMENTS,
  weekdayFromCycleDay,
  type TimetableSlot,
} from "@shared/timetable";
import { momentOfTime, type Moment } from "@shared/engines";
import { weekdayOrderFrom } from "@shared/weekStart";
import { useWeekStart } from "@/features/calendar/useWeekStart";
import { formatClockRange, formatDayMonth, type TemporalPreferences } from "@/lib/temporal";
import { sourceColor, useMutateTimetableConfig, type SourceWithItems } from "@/lib/sources";
import { Select } from "@/components/Select";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useToday } from "@/lib/useToday";
import { isoDay, mondayOf, dateFromIso } from "@/lib/dates";
import { Sheet } from "@/components/Sheet";
import styles from "./timetable.module.css";
import "./timetable.css";

type TFn = (key: string, options?: Record<string, unknown>) => string;
type DayColumn = { cycleDay: number; weekday: number; label: string };

const slotsInMoment = (slots: TimetableSlot[], cycleDay: number, moment: Moment) =>
  timetableOnCycleDay(slots, cycleDay).filter((slot) => momentOfTime(slot.start) === moment);

export function TimetableView({ source, embedded = false }: { source: SourceWithItems; embedded?: boolean }) {
  const { t, i18n } = useTranslation();
  const mutate = useMutateTimetableConfig(source.id);
  const canEdit = source.shared_role !== "member";
  const slots = useMemo(() => readTimetable(source.config), [source.config]);
  const cycleDays = timetableCycleDays(source.config);
  const today = useToday();
  const weekStart = useWeekStart();
  const weekOrder = useMemo(() => weekdayOrderFrom(weekStart), [weekStart]);
  const dayColumns = useMemo<DayColumn[]>(() => {
    if (cycleDays === 7) {
      return weekOrder.map((weekday) => ({
        cycleDay: cycleDayFromWeekday(weekday),
        weekday,
        label: t(`calendar.weekdayShort.${weekday}`),
      }));
    }
    return Array.from({ length: cycleDays }, (_, cycleDay) => {
      const weekday = weekdayFromCycleDay(cycleDay);
      return {
        cycleDay,
        weekday,
        label: t("timetable.dayCycle", {
          day: t(`calendar.weekdayShort.${weekday}`),
          week: Math.floor(cycleDay / 7) + 1,
        }),
      };
    });
  }, [cycleDays, i18n.language, t, weekOrder]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TimetableSlot | null>(null);
  const [week, setWeek] = useState(0);
  const selectedWeek = Math.min(week, cycleDays / 7 - 1);
  const visibleDays = cycleDays === 7 ? dayColumns : dayColumns.slice(selectedWeek * 7, selectedWeek * 7 + 7);
  const anchor = timetableCycleAnchor(source.config);
  const temporal = useAccountTemporal();
  const anchorLabel = anchor ? formatDayMonth(dateFromIso(anchor), i18n.language, temporal) : null;

  const changeCycle = (value: string) => {
    const days = Number(value);
    if (
      !canEdit ||
      days === cycleDays ||
      !TIMETABLE_CYCLE_OPTIONS.includes(days as (typeof TIMETABLE_CYCLE_OPTIONS)[number])
    )
      return;
    mutate.mutate({
      op: "set_cycle",
      days: days as (typeof TIMETABLE_CYCLE_OPTIONS)[number],
      anchor: isoDay(mondayOf(today)),
    });
  };

  return (
    <section
      className={`${styles.page} tt${embedded ? " tt--embedded" : ""}`}
      style={{ "--c": sourceColor(source) } as CSSProperties}
    >
      <div className="tt-head">
        <div>
          <div className="tt-title" role="heading" aria-level={2}>
            {t("timetable.titleDays", { days: cycleDays })}
          </div>
          <p className="tt-note">{t("timetable.noteCycle", { days: cycleDays })}</p>
        </div>
        <div className="tt-head-actions">
          <Select
            className="tt-cycle-select"
            value={String(cycleDays)}
            options={TIMETABLE_CYCLE_OPTIONS.map((days) => ({
              value: String(days),
              label: t("timetable.cycleOption", { days }),
            }))}
            onChange={changeCycle}
            ariaLabel={t("timetable.cycleLabel")}
            disabled={!canEdit || mutate.isPending}
          />
          {canEdit && (
            <button
              type="button"
              className="tt-add"
              aria-expanded={adding}
              onClick={() => setAdding((value) => !value)}
            >
              {adding ? t("common.cancel") : t("timetable.add")}
            </button>
          )}
        </div>
      </div>

      {(adding || editing) && canEdit && (
        <Sheet
          className={styles.page}
          label={editing ? t("source.editItem") : t("timetable.add")}
          onClose={() => {
            setAdding(false);
            setEditing(null);
          }}
        >
          <SlotForm
            key={editing?.id ?? "new"}
            initial={editing ?? undefined}
            onCancel={() => {
              setAdding(false);
              setEditing(null);
            }}
            dayColumns={dayColumns}
            t={t}
            pending={mutate.isPending}
            onSubmit={(slot) => {
              const mutation = editing
                ? { op: "update_slot" as const, id: editing.id, patch: slot }
                : { op: "add_slot" as const, slot };
              mutate.mutate(mutation, {
                onSuccess: () => {
                  setAdding(false);
                  setEditing(null);
                  // Turns on the timetable layer in the Calendar so the new slot (e.g. Sun 8-9h) appears.
                  try {
                    const key = "eut:cal_layers_on";
                    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
                    const list = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
                    const layer = `grade:${source.id}`;
                    if (!list.includes(layer)) localStorage.setItem(key, JSON.stringify([...list, layer]));
                  } catch {
                    /* session */
                  }
                },
              });
            }}
          />
          {mutate.isError && (
            <p className="tt-error" role="alert">
              {t("timetable.error")}
            </p>
          )}
        </Sheet>
      )}
      {mutate.isError && (
        <p className="tt-error" role="alert">
          {t("timetable.error")}
        </p>
      )}

      {cycleDays > 7 && (
        <div className={styles.weeks}>
          <div className={styles.weekButtons} aria-label={t("timetable.cycleLabel")}>
            {Array.from({ length: cycleDays / 7 }, (_, index) => (
              <button key={index} type="button" aria-pressed={index === selectedWeek} onClick={() => setWeek(index)}>
                {t("timetable.week", { defaultValue: "Semana {{week}}", week: index + 1 })}
              </button>
            ))}
          </div>
          {anchorLabel && (
            <p className="tt-note">
              {t("timetable.cycleAnchor", { defaultValue: "Primeiro ciclo: {{date}}", date: anchorLabel })}
            </p>
          )}
        </div>
      )}

      {slots.length === 0 ? (
        <button type="button" className="tt-empty" disabled={!canEdit} onClick={() => setAdding(true)}>
          {canEdit ? t("timetable.empty") : t("timetable.emptyReadonly")}
        </button>
      ) : (
        <>
          <div
            className="tt-grid-shell"
            tabIndex={0}
            role="region"
            aria-label={t("timetable.titleDays", { days: cycleDays })}
          >
            <div className="tt-grid" style={{ "--tt-days": 7 } as CSSProperties}>
              <span className="tt-corner" />
              {visibleDays.map((day) => (
                <span key={day.cycleDay} className="tt-weekday">
                  {day.label}
                </span>
              ))}
              {TIMETABLE_MOMENTS.map((moment) => (
                <TimetableRow
                  key={moment}
                  moment={moment}
                  slots={slots}
                  dayColumns={visibleDays}
                  t={t}
                  language={i18n.language}
                  temporal={temporal}
                  canEdit={canEdit}
                  onEdit={setEditing}
                  onDelete={(id) => mutate.mutate({ op: "delete_slot", id })}
                />
              ))}
            </div>
          </div>

          <div className="tt-mobile">
            {visibleDays.map((day) => {
              const daySlots = timetableOnCycleDay(slots, day.cycleDay);
              return (
                <section key={day.cycleDay} className="tt-mobile-day">
                  <div className="tt-mobile-dayname">{day.label}</div>
                  {daySlots.length === 0 && (
                    <p className={styles.emptyDay}>{t("timetable.emptyDay", { defaultValue: "Sem horários" })}</p>
                  )}
                  {daySlots.map((slot) => (
                    <SlotLine
                      key={slot.id}
                      slot={slot}
                      language={i18n.language}
                      temporal={temporal}
                      canEdit={canEdit}
                      t={t}
                      onEdit={() => setEditing(slot)}
                      onDelete={() => mutate.mutate({ op: "delete_slot", id: slot.id })}
                    />
                  ))}
                </section>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

function TimetableRow({
  moment,
  slots,
  dayColumns,
  t,
  language,
  temporal,
  canEdit,
  onEdit,
  onDelete,
}: {
  moment: Moment;
  slots: TimetableSlot[];
  dayColumns: DayColumn[];
  t: TFn;
  language: string;
  temporal: TemporalPreferences;
  canEdit: boolean;
  onEdit: (slot: TimetableSlot) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <>
      <span className="tt-moment">{t(`today.period.${moment}`)}</span>
      {dayColumns.map((day) => (
        <div key={day.cycleDay} className="tt-cell">
          {slotsInMoment(slots, day.cycleDay, moment).map((slot) => (
            <SlotLine
              key={slot.id}
              slot={slot}
              language={language}
              temporal={temporal}
              canEdit={canEdit}
              t={t}
              onEdit={() => onEdit(slot)}
              onDelete={() => onDelete(slot.id)}
            />
          ))}
        </div>
      ))}
    </>
  );
}

function SlotLine({
  slot,
  language,
  temporal,
  canEdit,
  t,
  onEdit,
  onDelete,
}: {
  slot: TimetableSlot;
  language: string;
  temporal: TemporalPreferences;
  canEdit: boolean;
  t: TFn;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="tt-slot">
      <span className="tt-slot-time">{formatClockRange(slot.start, slot.end, language, temporal)}</span>
      {canEdit ? (
        <button
          type="button"
          className={`tt-slot-copy ${styles.editSlot}`}
          onClick={onEdit}
          aria-label={`${t("source.editItem")}: ${slot.label}`}
        >
          <strong>{slot.label}</strong>
          {slot.detail && <small>{slot.detail}</small>}
          <span className={styles.editLabel}>{t("source.editItem")}</span>
        </button>
      ) : (
        <span className="tt-slot-copy">
          <strong>{slot.label}</strong>
          {slot.detail && <small>{slot.detail}</small>}
        </span>
      )}
      {canEdit && (
        <ConfirmDelete
          onConfirm={onDelete}
          label={t("timetable.delete")}
          question={t("timetable.deleteQuestion")}
          triggerClassName="tt-slot-delete"
        />
      )}
    </div>
  );
}

function SlotForm({
  dayColumns,
  t,
  pending,
  initial,
  onCancel,
  onSubmit,
}: {
  initial?: TimetableSlot;
  onCancel: () => void;
  dayColumns: DayColumn[];
  t: TFn;
  pending: boolean;
  onSubmit: (slot: TimetableSlot) => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [detail, setDetail] = useState(initial?.detail ?? "");
  const [cycleDay, setCycleDay] = useState(
    String(initial ? timetableSlotCycleDay(initial) : (dayColumns[0]?.cycleDay ?? 0)),
  );
  const [start, setStart] = useState(initial?.start ?? "08:00");
  const [end, setEnd] = useState(initial?.end ?? "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const clean = label.trim();
    if (pending || !clean || !start || (end && end <= start)) return;
    const day = Number(cycleDay);
    onSubmit({
      id: initial?.id ?? `g${crypto.randomUUID().slice(0, 12)}`,
      weekday: weekdayFromCycleDay(day),
      cycle_day: day,
      start,
      end,
      label: clean.slice(0, 120),
      detail: detail.trim().slice(0, 120),
    });
  };
  return (
    <form className="tt-form" onSubmit={submit}>
      <h2 className={styles.formTitle}>{initial ? t("source.editItem") : t("timetable.add")}</h2>
      <label>
        <span>{t("timetable.label")}</span>
        <input value={label} maxLength={120} autoFocus onChange={(event) => setLabel(event.target.value)} />
      </label>
      <label>
        <span>{t("timetable.day")}</span>
        <Select
          value={cycleDay}
          onChange={setCycleDay}
          ariaLabel={t("timetable.day")}
          options={dayColumns.map((day) => ({ value: String(day.cycleDay), label: day.label }))}
        />
      </label>
      <label>
        <span>{t("timetable.start")}</span>
        <input type="time" value={start} onChange={(event) => setStart(event.target.value)} />
      </label>
      <label>
        <span>{t("timetable.end")}</span>
        <input type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
      </label>
      <label className="tt-form-detail">
        <span>{t("timetable.detail")}</span>
        <input value={detail} maxLength={120} onChange={(event) => setDetail(event.target.value)} />
      </label>
      <button type="button" className="tt-add" onClick={onCancel}>
        {t("common.cancel")}
      </button>
      <button
        type="submit"
        className="tt-save"
        disabled={pending || !label.trim() || !start || (!!end && end <= start)}
      >
        {t("common.save")}
      </button>
    </form>
  );
}

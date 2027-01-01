// src/features/planner/PlannerView.tsx: `planner` source (Studies), "Subjects + timeline" redesign (Direction A,
// chosen 2026-07-14). Fixes the 3 problems testers had:
//  • SUBJECT = just name + color (the cryptic "deadline note" is gone; deadlines live in ACTIVITIES). (#8)
//  • SMART ENTRY: what · subject · when · type + REPETITION (once / weekly / every N / SPACED REVIEW D+1…D+30) →
//    generates the dates in one go (shared/planner.ts). Kills manual entry. (#8)
//  • UNIVERSAL: "frame as" exam/course/term/self-study/book, without being tied to one country. (#16)
//  • VIEW: timeline by day ⇄ CALENDAR (month). (#12)
// Engine untouched: each date is a planner item (payload.date); no new table or column.

import { MuteToggle } from "@/components/MuteToggle";
import { muteKey } from "@shared/notificationMutes";
import { isNativeApp } from "@/lib/native";
import { Select } from "@/components/Select";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { sourceKey } from "@shared/keys";
import type { SourceItem } from "@shared/types";
import { revOf, studySeriesDates, type RepeatMode } from "@shared/planner";
import { readStudyPreferences, type StudyPreferences } from "@shared/study";
import { classesInCell, classesOnWeekday, readClasses, classMomentsForGrid, type ClassSlot } from "@shared/timetable";
import { activePlannerPeriod, disciplineInPeriod, readPeriods, type PlannerPeriod } from "@shared/plannerConfig";
import type { Moment } from "@shared/engines";
import { weekdayOrderFrom } from "@shared/weekStart";
import { useWeekStart } from "@/features/calendar/useWeekStart";
import { useAddItem, useDeleteItem, useUpdateItem, useMutatePlannerConfig, type SourceWithItems } from "@/lib/sources";
import { useDoneKeys, useToggleCompletion } from "@/lib/completion";
import { isoDay, dateFromIso } from "@/lib/dates";
import { useToday } from "@/lib/useToday";
import {
  formatCalendarDay,
  formatCalendarMonth,
  formatCalendarShort,
  formatClockRange,
  formatDayMonth,
  localeWithRegion,
  type TemporalPreferences,
} from "@/lib/temporal";
import { localeForDevice } from "@/lib/region";
import { useAccountTemporal } from "@/lib/useTemporal";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { SourceEmpty } from "@/components/SourceEmpty";
import { Sheet } from "@/components/Sheet";
import { useLearned } from "@/lib/useLearned";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useModalA11y } from "@/lib/useModalA11y";
import "./planner.css";
import tabs from "@/components/tabs.module.css";
import styles from "./planner.module.css";
import { PenGlyph } from "@/components/PenGlyph";
import { useSubjectNotebook } from "./useSubjectNotebook";

interface Discipline {
  key: string;
  label: string;
  color: string;
  period?: string;
  notebook?: string;
}
type SubjectNotebook = ReturnType<typeof useSubjectNotebook>;
type DisciplinePatch = Partial<Omit<Discipline, "period" | "notebook">> & { period?: string | null };
const PALETTE = [
  "var(--cat-1)",
  "var(--cat-2)",
  "var(--cat-3)",
  "var(--cat-4)",
  "var(--cat-5)",
  "var(--cat-6)",
  "var(--cat-7)",
];
const strOf = (v: unknown) => (typeof v === "string" ? v : "");

function studyUnitLabel(study: StudyPreferences, t: (k: string) => string): string {
  if (study.unitMode === "custom") return study.unitCustom || t("source.planner.unit.discipline");
  return t(`source.planner.unit.${study.unitMode}`);
}

function studyPeriodLabel(study: StudyPreferences, t: (k: string) => string): string | null {
  if (study.periodMode === "none") return null;
  if (study.periodMode === "custom") return study.periodCustom || null;
  return t(`source.planner.period.${study.periodMode}`);
}

type StudyUpdate = StudyPreferences | ((current: StudyPreferences) => StudyPreferences);

/** Short day in the account's format, for labels and rows. */
function useShortDay(): (iso: string) => string {
  const { i18n } = useTranslation();
  const temporal = useAccountTemporal();
  return (iso) => formatDayMonth(dateFromIso(iso), i18n.language, temporal);
}

function daysUntil(iso: string, today: Date): number {
  const a = dateFromIso(iso);
  a.setHours(12, 0, 0, 0);
  const b = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12, 0, 0, 0);
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
}

// Rare and concrete setting: what the person calls the plan's divisions and the free-form term name.
//
// Focus trap (a11y): the panel floats over the rest of the screen (position: absolute, planner.css): without a
// trap, Tab escaped behind it. `PlanMenuPanel` only mounts while the menu is open, so `useModalA11y` captures the
// "···" button as the trigger, keeps Tab inside the panel and returns focus to it on close (same pattern as
// AreaShared/EventDialog).
function PlanMenu({
  study,
  setStudy,
  t,
}: {
  study: StudyPreferences;
  setStudy: (update: StudyUpdate) => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => {
      document.removeEventListener("mousedown", onDoc);
    };
  }, [open]);
  return (
    <div className="pl-more" ref={ref}>
      <button
        type="button"
        className="pl-more-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("source.planner.planOptions")}
        onClick={() => setOpen(!open)}
      >
        ···
      </button>
      {open && <PlanMenuPanel study={study} setStudy={setStudy} t={t} onClose={() => setOpen(false)} />}
    </div>
  );
}

function PlanMenuPanel({
  study,
  setStudy,
  t,
  onClose,
}: {
  study: StudyPreferences;
  setStudy: (update: StudyUpdate) => void;
  t: (k: string, o?: Record<string, unknown>) => string;
  onClose: () => void;
}) {
  const panelRef = useModalA11y<HTMLDivElement>(onClose);
  return (
    <div
      ref={panelRef}
      className="pl-more-menu"
      role="dialog"
      aria-label={t("source.planner.planOptions")}
      tabIndex={-1}
    >
      <StudySettings study={study} setStudy={setStudy} t={t} />
    </div>
  );
}

function StudySettings({
  study,
  setStudy,
  t,
}: {
  study: StudyPreferences;
  setStudy: (update: StudyUpdate) => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const currentUnit = studyUnitLabel(study, t);
  const currentPeriod = studyPeriodLabel(study, t) ?? "";
  const [unitCustom, setUnitCustom] = useState(currentUnit);
  const [periodCustom, setPeriodCustom] = useState(currentPeriod);

  useEffect(() => {
    setUnitCustom(currentUnit);
    setPeriodCustom(currentPeriod);
  }, [currentPeriod, currentUnit]);

  const saveUnitCustom = () => {
    const value = unitCustom.trim().slice(0, 80);
    const defaultLabel = t("source.planner.unit.discipline");
    setStudy((current) => ({
      ...current,
      unitMode: !value || value === defaultLabel ? "discipline" : "custom",
      unitCustom: !value || value === defaultLabel ? "" : value,
    }));
  };
  const savePeriodCustom = () => {
    const value = periodCustom.trim().slice(0, 80);
    setStudy((current) => ({
      ...current,
      periodMode: value ? "custom" : "none",
      periodCustom: value,
    }));
  };

  return (
    <div className="pl-more-settings">
      <div className="pl-more-settings-title">{t("source.planner.planOrganization")}</div>
      <label className="pl-more-setting">
        <span>{t("source.planner.planDivisions")}</span>
        <input
          className="pl-more-input"
          value={unitCustom}
          maxLength={80}
          placeholder={t("source.planner.unit.discipline")}
          aria-label={t("source.planner.planDivisions")}
          onChange={(e) => setUnitCustom(e.target.value)}
          onBlur={saveUnitCustom}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      </label>
      <p className="pl-more-note">{t("source.planner.planDivisionsHint")}</p>
      <label className="pl-more-setting">
        <span>{t("source.planner.periodName")}</span>
        <input
          className="pl-more-input"
          value={periodCustom}
          maxLength={80}
          placeholder={t("source.planner.periodCustomPlaceholder")}
          aria-label={t("source.planner.periodName")}
          onChange={(e) => setPeriodCustom(e.target.value)}
          onBlur={savePeriodCustom}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      </label>
      <p className="pl-more-note">{t("source.planner.periodNameHint")}</p>
    </div>
  );
}

export function PlannerView({ source }: { source: SourceWithItems }) {
  // phase 2 of removing Edit (2026-07-25): rescheduling/renaming/deleting dated items becomes a quiet DISCLOSURE;
  // subject tools live on the card itself, always.
  const [manage, setManage] = useState(false);
  const { t, i18n } = useTranslation();
  const temporal: TemporalPreferences = useAccountTemporal();
  const { data: doneKeys } = useDoneKeys("");
  const toggle = useToggleCompletion("");
  const addItem = useAddItem(source.id);
  const deleteItem = useDeleteItem(source.id);
  const updateItem = useUpdateItem(source.id);
  const mutateConfig = useMutatePlannerConfig(source.id);
  const canConfigure = source.shared_role !== "member";
  const notebook = useSubjectNotebook(source);

  const allDisciplines: Discipline[] = Array.isArray(source.config.disciplines)
    ? (source.config.disciplines as Discipline[])
    : [];
  const discByKey = useMemo(() => new Map(allDisciplines.map((d) => [d.key, d])), [allDisciplines]);
  // TERMS: the screen shows one term at a time (the current one, unless chosen); a subject without a term counts in
  // all of them, and whoever never created a term sees everything as before.
  const periods = readPeriods(source.config).sort((a, b) => a.start.localeCompare(b.start));
  const [periodChoice, setPeriodChoice] = useState<string | null>(null);
  const [newPeriod, setNewPeriod] = useState(false),
    [editPeriod, setEditPeriod] = useState(false);
  const periodDay = isoDay(useToday());
  const shownPeriod = periods.find((p) => p.id === periodChoice) ?? activePlannerPeriod(source.config, periodDay);
  const disciplines = allDisciplines.filter((d) => disciplineInPeriod(d, shownPeriod));
  const outsidePeriod = new Set(allDisciplines.filter((d) => !disciplineInPeriod(d, shownPeriod)).map((d) => d.key));
  const inShownPeriod = (discipline: Discipline): Discipline =>
    shownPeriod ? { ...discipline, period: shownPeriod.id } : discipline;
  const storedStudy = readStudyPreferences(source.config);
  const [studyDraft, setStudyDraft] = useState<StudyPreferences>(storedStudy);
  const studyDraftRef = useRef<StudyPreferences>(storedStudy);
  useEffect(() => {
    const current = readStudyPreferences(source.config);
    studyDraftRef.current = current;
    setStudyDraft(current);
  }, [source.config]);
  const study = studyDraft;
  const unitLabel = studyUnitLabel(study, t);
  const periodLabel = studyPeriodLabel(study, t);

  const today = useToday();
  const todayIso = isoDay(today);
  const items = source.items
    .filter((i) => !i.hidden && !outsidePeriod.has(strOf(i.payload.discipline)))
    .sort((a, b) => a.position - b.position);

  const [view, setView] = useState<"timeline" | "calendar">("timeline");
  const [adding, setAdding] = useState(false);
  const [editingItem, setEditingItem] = useState<SourceItem | null>(null);

  // WEEK TIMETABLE (2026-08-13): the term's fixed class times. Studies knew which DAY to study and never knew WHAT
  // TIME class is. The timetable lives in the config (shared/timetable.ts) and is edited INSIDE the subject: a
  // single place to edit, and the timetable is the visual reading of it.
  const classes = readClasses(source.config).filter((slot) => !outsidePeriod.has(slot.discipline));
  // same week order as the Calendar: Sunday in the US, Monday elsewhere.
  const weekStart = useWeekStart();
  const weekOrder = useMemo(() => weekdayOrderFrom(weekStart), [weekStart]);
  const [classesOf, setClassesOf] = useState<string | null>(null);
  // timetable cell the person tapped (day + period): the second path to creation
  const [newIn, setNewIn] = useState<{ weekday: number; moment: Moment } | null>(null);
  // Switching Studies, view or term closes the open panel: it was about the previous context (#90 B14).
  useEffect(() => {
    setAdding(false);
    setEditingItem(null);
    setClassesOf(null);
    setNewIn(null);
  }, [source.id, view, shownPeriod?.id]);

  const newSlot = (discipline: string, weekday: number, start: string, end: string, room: string): ClassSlot => ({
    id: "c" + Math.random().toString(36).slice(2, 8),
    discipline,
    weekday,
    start,
    end,
    room: room.trim().slice(0, 80),
  });

  /**
   * TIMETABLE path: the subject can be born together with the class time. A single write: creating the subject in
   * one call and the class in another would leave the timetable half-done if the second failed.
   */
  const createFromGrade = async (input: {
    disciplineKey: string;
    newName: string;
    weekday: number;
    start: string;
    end: string;
    room: string;
  }) => {
    const label = input.newName.trim().slice(0, 80);
    if (input.disciplineKey) {
      await mutateConfig.mutateAsync({
        op: "add_class",
        slot: newSlot(input.disciplineKey, input.weekday, input.start, input.end, input.room),
      });
      return;
    }
    if (!label) return;
    const discipline: Discipline = inShownPeriod({
      key: "d" + Math.random().toString(36).slice(2, 8),
      label,
      color: PALETTE[disciplines.length % PALETTE.length]!,
    });
    await mutateConfig.mutateAsync({
      op: "add_discipline_class",
      discipline,
      slot: newSlot(discipline.key, input.weekday, input.start, input.end, input.room),
    });
  };

  /** "New subject" straight from the activity form: you can start from an empty plan. */
  const createDiscipline = async (name: string): Promise<string> => {
    const discipline: Discipline = inShownPeriod({
      key: "d" + Math.random().toString(36).slice(2, 8),
      label: name.trim().slice(0, 80),
      color: PALETTE[disciplines.length % PALETTE.length]!,
    });
    await mutateConfig.mutateAsync({ op: "add_discipline", discipline });
    return discipline.key;
  };

  const setStudy = (update: StudyUpdate) => {
    // Updates the reference before the network: two quick blurs compose on each other even before React Query
    // returns the first response.
    const next = typeof update === "function" ? update(studyDraftRef.current) : update;
    studyDraftRef.current = next;
    setStudyDraft(next);
    mutateConfig.mutate({
      op: "set_study",
      study_unit: next.unitMode,
      study_unit_custom: next.unitCustom,
      study_period: next.periodMode,
      study_period_custom: next.periodCustom,
    });
  };

  const keyOf = (dateIso: string, id: string) => sourceKey(source.id, dateIso, id);
  const isDone = (dateIso: string, id: string) => doneKeys?.has(keyOf(dateIso, id)) ?? false;

  // design verdict (2026-07-26): STRUCTURED creation (what·subject·when·repetition) gets its own surface: bottom
  // sheet on touch, edge panel on desktop. A single field (new subject) stays in-flow. The reference list stays
  // visible behind the light scrim.
  const cadastroSheet = adding ? (
    <Sheet className={styles.page} label={t("source.planner.newActivity")} onClose={() => setAdding(false)}>
      <SmartCadastro
        disciplines={disciplines}
        unitLabel={unitLabel}
        todayIso={todayIso}
        t={t}
        items={items}
        weekOrder={weekOrder}
        onCreateDiscipline={canConfigure ? createDiscipline : undefined}
        onCancel={() => setAdding(false)}
        onCreate={async (what, discipline, exam, startIso, mode, weekdays, everyN) => {
          // The same dates the button counted: the series is cut at this subject's already registered exam
          // (reviewing after it is noise in Today). With no exam, the whole series goes out.
          const dates = studySeriesDates(startIso, { mode, weekdays, everyN }, items, discipline);
          if (mode === "spaced") {
            await addItem.mutateAsync({ title: what, kind: "study", payload: { date: dates[0], discipline, exam } });
            for (let i = 1; i < dates.length; i++)
              await addItem.mutateAsync({
                title: `${what} — ${t("source.planner.review")}`,
                kind: "study",
                payload: { date: dates[i]!, discipline, exam: false, rev: { i, of: dates.length - 1 } },
              });
          } else {
            for (const d of dates)
              await addItem.mutateAsync({ title: what, kind: "study", payload: { date: d, discipline, exam } });
          }
          setAdding(false);
        }}
      />
    </Sheet>
  ) : null;

  // The TIMETABLE and its two edit doors. It lives in one place because it appears on both screens: on the full
  // page and in the empty state, since it is how you can start without any subject.
  const openDisc = canConfigure && classesOf ? (discByKey.get(classesOf) ?? null) : null;
  const timetable =
    !canConfigure && classes.length === 0 ? null : (
      <>
        <TimetableSection
          classes={classes}
          discByKey={discByKey}
          weekOrder={weekOrder}
          temporal={temporal}
          language={i18n.language}
          t={t}
          headerAction={canConfigure ? <PlanMenu study={study} setStudy={setStudy} t={t} /> : undefined}
          onOpenClasses={canConfigure ? setClassesOf : undefined}
          onAddInCell={canConfigure ? (weekday, moment) => setNewIn({ weekday, moment }) : undefined}
        />
        {openDisc && (
          <Sheet className={styles.page} label={t("source.planner.classesLabel")} onClose={() => setClassesOf(null)}>
            <ClassEditor
              discipline={openDisc}
              slots={classes.filter((c) => c.discipline === openDisc.key)}
              defaultWeekday={today.getDay()}
              weekOrder={weekOrder}
              temporal={temporal}
              language={i18n.language}
              t={t}
              onAdd={(weekday, start, end, room) =>
                mutateConfig.mutateAsync({
                  op: "add_class",
                  slot: newSlot(openDisc.key, weekday, start, end, room),
                })
              }
              onDelete={(id) => mutateConfig.mutate({ op: "delete_class", id })}
              onClose={() => setClassesOf(null)}
            />
          </Sheet>
        )}
        {canConfigure && newIn && (
          <Sheet className={styles.page} label={t("source.planner.newClassHead")} onClose={() => setNewIn(null)}>
            <GradeCellForm
              disciplines={disciplines}
              unitLabel={unitLabel}
              weekday={newIn.weekday}
              moment={newIn.moment}
              language={i18n.language}
              region={temporal.region}
              t={t}
              onCreate={async (input) => {
                await createFromGrade({ ...input, weekday: newIn.weekday });
                setNewIn(null);
              }}
              onCancel={() => setNewIn(null)}
            />
          </Sheet>
        )}
      </>
    );

  // Newly created source: one sentence and one action. The timetable, the terms and the activities all hang from a
  // subject, so an empty grid of "+" cells in front of it only hid where to start.
  if (canConfigure && disciplines.length === 0 && items.length === 0 && classes.length === 0 && periods.length === 0) {
    return (
      <div className={`${styles.page} pl`}>
        <p className={styles.start}>{t("source.planner.start")}</p>
        <MateriaSection
          disciplines={disciplines}
          unitLabel={unitLabel}
          now={() => null}
          canConfigure
          onAdd={(discipline) => mutateConfig.mutate({ op: "add_discipline", discipline: inShownPeriod(discipline) })}
          onEdit={(key, patch) => mutateConfig.mutate({ op: "update_discipline", key, ...patch })}
          onDelete={(key) => mutateConfig.mutate({ op: "delete_discipline", key })}
          t={t}
          nextColor={PALETTE[0]!}
          classCountOf={() => 0}
          onOpenClasses={setClassesOf}
          periods={periods}
          notebook={notebook}
        />
      </div>
    );
  }

  if (disciplines.length === 0 && items.length === 0) {
    return (
      <div className={`${styles.page} pl`}>
        {periods.length > 0 || canConfigure ? (
          <div className={styles.periods} role="group" aria-label={t("source.planner.periods.label")}>
            {periods.length === 0 && periodLabel && <span className="pl-period">{periodLabel}</span>}
            {periods.map((period) => (
              <button
                key={period.id}
                type="button"
                className={styles.periodChip}
                aria-pressed={period.id === shownPeriod?.id}
                onClick={() => setPeriodChoice(period.id)}
              >
                {period.label}
              </button>
            ))}
            {canConfigure && shownPeriod && (
              <button
                type="button"
                className={styles.periodAdd}
                aria-label={`${t("source.planner.periods.edit")} · ${shownPeriod.label}`}
                onClick={() => {
                  setEditPeriod((open) => !open);
                  setNewPeriod(false);
                }}
              >
                <PenGlyph size={16} />
              </button>
            )}
            {canConfigure && (
              <button
                type="button"
                className={styles.periodAdd}
                onClick={() => {
                  setNewPeriod((open) => !open);
                  setEditPeriod(false);
                }}
              >
                {t("source.planner.periods.add")}
              </button>
            )}
          </div>
        ) : (
          periodLabel && (
            <div className="pl-top">
              <span className="pl-period">{periodLabel}</span>
            </div>
          )
        )}
        {editPeriod && canConfigure && shownPeriod && (
          <PeriodForm
            key={shownPeriod.id}
            t={t}
            first={false}
            pending={mutateConfig.isPending}
            initial={shownPeriod}
            onCancel={() => setEditPeriod(false)}
            onSave={async ({ id, label, start, end }) => {
              await mutateConfig.mutateAsync({ op: "update_period", id, label, start, end });
              setEditPeriod(false);
            }}
            onDelete={() => {
              mutateConfig.mutate({ op: "delete_period", id: shownPeriod.id });
              setPeriodChoice(null);
              setEditPeriod(false);
            }}
          />
        )}
        {newPeriod && canConfigure && (
          <PeriodForm
            t={t}
            first={periods.length === 0}
            pending={mutateConfig.isPending}
            onCancel={() => setNewPeriod(false)}
            onSave={async (period) => {
              await mutateConfig.mutateAsync({ op: "add_period", period, adopt_unassigned: periods.length === 0 });
              setPeriodChoice(period.id);
              setNewPeriod(false);
            }}
          />
        )}
        {timetable}
        {canConfigure && (
          <MateriaSection
            disciplines={disciplines}
            unitLabel={unitLabel}
            now={() => null}
            canConfigure={canConfigure}
            onAdd={(discipline) => mutateConfig.mutate({ op: "add_discipline", discipline: inShownPeriod(discipline) })}
            onEdit={(key, patch) => mutateConfig.mutate({ op: "update_discipline", key, ...patch })}
            onDelete={(key) => mutateConfig.mutate({ op: "delete_discipline", key })}
            t={t}
            nextColor={PALETTE[disciplines.length % PALETTE.length]!}
            classCountOf={(k) => classes.filter((c) => c.discipline === k).length}
            onOpenClasses={setClassesOf}
            periods={periods}
            notebook={notebook}
          />
        )}
        <SourceEmpty
          title={t("source.planner.emptyTitleUniversal")}
          ctaLabel={t("source.planner.emptyCta")}
          onCta={() => setAdding(true)}
        />
        {cadastroSheet}
      </div>
    );
  }

  // a subject's "now" = the next not-done activity (today onwards)
  const discNow = (key: string): string | null => {
    const nxt = items
      .filter(
        (it) =>
          strOf(it.payload.discipline) === key &&
          strOf(it.payload.date) &&
          daysUntil(strOf(it.payload.date), today) >= 0 &&
          !isDone(strOf(it.payload.date), it.id),
      )
      .sort((a, b) => strOf(a.payload.date).localeCompare(strOf(b.payload.date)));
    return nxt[0]?.title ?? null;
  };

  const fmtDayLabel = (iso: string) => {
    const d = daysUntil(iso, today);
    if (d === 0) return t("source.planner.dayToday");
    if (d === 1) return t("source.planner.dayTomorrow");
    return formatCalendarDay(dateFromIso(iso), i18n.language, temporal);
  };
  // G1 (refinement): end of the "X days left" countdown and of the "overdue" label (scoreboard/guilt). Only calm
  // proximity remains: today/tomorrow; for the rest, the date (badge) already says when, without counting.
  const dueSoon = (d: number): string =>
    d === 0 ? t("source.planner.dueToday") : d === 1 ? t("source.planner.dueTomorrow") : "";

  // FE1: the ORIGINAL date of a review left behind: information, never guilt. No "N days ago", no "overdue": a
  // weekday when recent ("from Friday"), the date when old.
  const originWhen = (iso: string): string => {
    const target = dateFromIso(iso);
    if (daysUntil(iso, today) >= -6) {
      return new Intl.DateTimeFormat(localeForDevice(i18n.language), { weekday: "long" })
        .format(target)
        .split(/[-\s]/)[0]!;
    }
    return formatCalendarShort(target, i18n.language, temporal);
  };

  // activities (non-exam) from today onwards, grouped by day
  const upcoming = items
    .filter((it) => !it.payload.exam && strOf(it.payload.date) && daysUntil(strOf(it.payload.date), today) >= 0)
    .map((it) => ({ it, iso: strOf(it.payload.date) }))
    .sort((a, b) => a.iso.localeCompare(b.iso));
  const byDay = new Map<string, { it: SourceItem; iso: string }[]>();
  for (const row of upcoming.slice(0, 40)) {
    const l = byDay.get(row.iso) ?? [];
    l.push(row);
    byDay.set(row.iso, l);
  }
  const dayGroups = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const deadlines = items
    .filter((it) => it.payload.exam && strOf(it.payload.date))
    .map((it) => ({ it, iso: strOf(it.payload.date), days: daysUntil(strOf(it.payload.date), today) }))
    .sort((a, b) => a.days - b.days);

  const renderRow = (it: SourceItem, iso: string, from?: string) => {
    const disc = discByKey.get(strOf(it.payload.discipline));
    const done = isDone(iso, it.id);
    const rev = revOf(it);
    return (
      <div className={styles.activity} key={it.id}>
        <button
          type="button"
          className="pl-row"
          data-done={done ? "1" : "0"}
          aria-pressed={done}
          style={{ "--d": disc?.color ?? "var(--accent)" } as CSSProperties}
          onClick={() => toggle.mutate({ source_key: keyOf(iso, it.id), done: !done })}
        >
          <span className="pl-row-check" aria-hidden="true">
            {done ? "✓" : ""}
          </span>
          <span className="pl-row-title">{it.title}</span>
          {disc && <span className="pl-row-disc">{disc.label}</span>}
          {rev && <span className="pl-row-rev">{t("source.planner.revProgress", { n: rev.i, of: rev.of })}</span>}
          {from && <span className="pl-row-from">{t("source.planner.reviewFrom", { when: from })}</span>}
        </button>
        <button
          type="button"
          className={styles.editActivity}
          aria-label={`${t("source.planner.editTask")}: ${it.title}`}
          onClick={() => setEditingItem(it)}
        >
          {t("source.editItem")}
        </button>
      </div>
    );
  };

  // FE1: reviews left behind (past date, not yet done). The mechanism the app created, spaced repetition, no longer
  // vanishes: it gets a quiet place, "To pick back up", checkable like any other. No red, no "overdue", no day
  // counting.
  const resume = items
    .filter((it) => {
      const d = strOf(it.payload.date);
      return revOf(it) != null && d !== "" && daysUntil(d, today) < 0 && !isDone(d, it.id);
    })
    .sort((a, b) => strOf(a.payload.date).localeCompare(strOf(b.payload.date)));

  return (
    <div className={`${styles.page} pl`}>
      {periods.length > 0 || canConfigure ? (
        <div className={styles.periods} role="group" aria-label={t("source.planner.periods.label")}>
          {periods.length === 0 && periodLabel && <span className="pl-period">{periodLabel}</span>}
          {periods.map((period) => (
            <button
              key={period.id}
              type="button"
              className={styles.periodChip}
              aria-pressed={period.id === shownPeriod?.id}
              onClick={() => setPeriodChoice(period.id)}
            >
              {period.label}
            </button>
          ))}
          {canConfigure && shownPeriod && (
            <button
              type="button"
              className={styles.periodAdd}
              aria-label={`${t("source.planner.periods.edit")} · ${shownPeriod.label}`}
              onClick={() => {
                setEditPeriod((open) => !open);
                setNewPeriod(false);
              }}
            >
              <PenGlyph size={16} />
            </button>
          )}
          {canConfigure && (
            <button
              type="button"
              className={styles.periodAdd}
              onClick={() => {
                setNewPeriod((open) => !open);
                setEditPeriod(false);
              }}
            >
              {t("source.planner.periods.add")}
            </button>
          )}
        </div>
      ) : (
        periodLabel && (
          <div className="pl-top">
            <span className="pl-period">{periodLabel}</span>
          </div>
        )
      )}
      {editPeriod && canConfigure && shownPeriod && (
        <PeriodForm
          key={shownPeriod.id}
          t={t}
          first={false}
          pending={mutateConfig.isPending}
          initial={shownPeriod}
          onCancel={() => setEditPeriod(false)}
          onSave={async ({ id, label, start, end }) => {
            await mutateConfig.mutateAsync({ op: "update_period", id, label, start, end });
            setEditPeriod(false);
          }}
          onDelete={() => {
            mutateConfig.mutate({ op: "delete_period", id: shownPeriod.id });
            setPeriodChoice(null);
            setEditPeriod(false);
          }}
        />
      )}
      {newPeriod && canConfigure && (
        <PeriodForm
          t={t}
          first={periods.length === 0}
          pending={mutateConfig.isPending}
          onCancel={() => setNewPeriod(false)}
          onSave={async (period) => {
            await mutateConfig.mutateAsync({ op: "add_period", period, adopt_unassigned: periods.length === 0 });
            setPeriodChoice(period.id);
            setNewPeriod(false);
          }}
        />
      )}

      {/* WEEK TIMETABLE: the priority view: it is the skeleton of the term and what the person looks at every
         day. Comes before subjects, and you can create a subject straight from it. */}
      {timetable}

      {/* SUBJECTS & TOPICS: just name + color */}
      <MateriaSection
        disciplines={disciplines}
        unitLabel={unitLabel}
        now={discNow}
        canConfigure={canConfigure}
        onAdd={(discipline) => mutateConfig.mutate({ op: "add_discipline", discipline: inShownPeriod(discipline) })}
        onEdit={(key, patch) => mutateConfig.mutate({ op: "update_discipline", key, ...patch })}
        onDelete={(key) => mutateConfig.mutate({ op: "delete_discipline", key })}
        t={t}
        nextColor={PALETTE[disciplines.length % PALETTE.length]!}
        classCountOf={(k) => classes.filter((c) => c.discipline === k).length}
        onOpenClasses={setClassesOf}
        periods={periods}
        notebook={notebook}
      />

      {/* NEW ACTIVITY: opens its own surface (the button stays; the list is not pushed) */}
      <button type="button" className="pl-addbtn" onClick={() => setAdding(true)}>
        + {t("source.planner.newActivity")}
      </button>
      {cadastroSheet}
      {editingItem && (
        <Sheet className={styles.page} label={t("source.planner.editTask")} onClose={() => setEditingItem(null)}>
          <h2 className={styles.editorTitle}>{t("source.planner.editTask")}</h2>
          <ul className={styles.editorList}>
            <ManageRow
              key={editingItem.id}
              item={editingItem}
              disciplines={disciplines}
              unitLabel={unitLabel}
              t={t}
              initiallyEditing
              onCancel={() => setEditingItem(null)}
              onSave={async (payload, title) => {
                await updateItem.mutateAsync({ itemId: editingItem.id, title, payload });
                setEditingItem(null);
              }}
              onDelete={() => deleteItem.mutate(editingItem.id, { onSuccess: () => setEditingItem(null) })}
            />
          </ul>
        </Sheet>
      )}

      {/* NEXT DAYS: timeline ⇄ calendar */}
      <section className="pl-sec">
        <div className="pl-sec-head">
          <div className="pl-sec-label" role="heading" aria-level={2}>
            {t("source.planner.upcomingLabel")}
          </div>
          <div className={`${tabs.tabs} ${styles.viewToggle}`}>
            <button
              type="button"
              aria-pressed={view === "timeline"}
              data-on={view === "timeline" ? "1" : "0"}
              onClick={() => setView("timeline")}
            >
              {t("source.planner.viewTimeline")}
            </button>
            <button
              type="button"
              aria-pressed={view === "calendar"}
              data-on={view === "calendar" ? "1" : "0"}
              onClick={() => setView("calendar")}
            >
              {t("source.planner.viewCalendar")}
            </button>
          </div>
        </div>

        {view === "timeline" ? (
          dayGroups.length > 0 ? (
            <div className="pl-timeline">
              {dayGroups.map(([iso, rows]) => (
                <div className="pl-tl-day" key={iso} data-today={iso === todayIso ? "1" : "0"}>
                  <div className="pl-tl-daylabel">{fmtDayLabel(iso)}</div>
                  <div className="pl-tl-rows">{rows.map(({ it }) => renderRow(it, iso))}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="pl-empty-soft">{t("source.planner.upcomingEmpty")}</p>
          )
        ) : (
          <CalendarMonth items={items} discByKey={discByKey} today={today} t={t} i18n={i18n} temporal={temporal} />
        )}
      </section>

      {/* TO PICK BACK UP (FE1): reviews left behind, in a calm place. They never vanished from the app that
         created them; they just wait, without pressure. Checkable like any review (same key). */}
      {resume.length > 0 && (
        <section className="pl-sec">
          <div className="pl-sec-label" role="heading" aria-level={2}>
            {t("source.planner.resumeLabel")}
          </div>
          <p className="pl-resume-note">{t("source.planner.resumeNote")}</p>
          <div className="pl-tl-rows">
            {resume.map((it) => renderRow(it, strOf(it.payload.date), originWhen(strOf(it.payload.date))))}
          </div>
        </section>
      )}

      {/* EXAMS & ASSIGNMENTS */}
      {deadlines.length > 0 && (
        <section className="pl-sec">
          <div className="pl-sec-label" role="heading" aria-level={2}>
            {t("source.planner.deadlinesLabel")}
          </div>
          <div className="pl-deadlines">
            {deadlines.map(({ it, iso, days }) => {
              const disc = discByKey.get(strOf(it.payload.discipline));
              const done = isDone(iso, it.id);
              return (
                <div key={it.id} className={styles.activity}>
                  <button
                    type="button"
                    className="pl-deadline"
                    aria-pressed={done}
                    data-done={done ? "1" : "0"}
                    data-urgent={days >= 0 && days <= 3 ? "1" : "0"}
                    onClick={() => toggle.mutate({ source_key: keyOf(iso, it.id), done: !done })}
                  >
                    <span
                      className="pl-deadline-date"
                      style={{ "--d": disc?.color ?? "var(--accent)" } as CSSProperties}
                    >
                      <b>{dateFromIso(iso).getDate()}</b>
                      <i>{new Intl.DateTimeFormat(i18n.language, { month: "short" }).format(dateFromIso(iso))}</i>
                    </span>
                    <span className="pl-deadline-title">
                      {it.title}
                      {disc && <em> · {disc.label}</em>}
                    </span>
                    {dueSoon(days) && <span className="pl-deadline-count">{dueSoon(days)}</span>}
                  </button>
                  <button
                    type="button"
                    className={styles.editActivity}
                    aria-label={`${t("source.planner.editTask")}: ${it.title}`}
                    onClick={() => setEditingItem(it)}
                  >
                    {t("source.editItem")}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* managing dated items (reschedule/rename/delete): quiet disclosure */}
      <button type="button" className="eut-more-toggle" aria-expanded={manage} onClick={() => setManage((v) => !v)}>
        {t("source.planner.manageHead")}
      </button>
      {manage && (
        <PlannerManage
          source={source}
          disciplines={disciplines}
          unitLabel={unitLabel}
          onEditItem={async (id, payload, title) => {
            await updateItem.mutateAsync({ itemId: id, title, payload });
          }}
          onDeleteItem={(id) => deleteItem.mutate(id)}
          t={t}
        />
      )}
    </div>
  );
}

// -- SUBJECTS (just name + color) --
function PeriodForm({
  t,
  first,
  pending,
  onSave,
  onCancel,
  initial,
  onDelete,
}: {
  t: (key: string) => string;
  first: boolean;
  pending: boolean;
  initial?: PlannerPeriod;
  onSave: (period: { id: string; label: string; start: string; end: string }) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? ""),
    [start, setStart] = useState(initial?.start ?? ""),
    [end, setEnd] = useState(initial?.end ?? ""),
    [failed, setFailed] = useState(false);
  const valid = label.trim() !== "" && start !== "" && end !== "" && end >= start;
  return (
    <form
      className={styles.periodForm}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || pending) return;
        setFailed(false);
        void onSave({
          id: initial?.id ?? "p" + Math.random().toString(36).slice(2, 8),
          label: label.trim().slice(0, 80),
          start,
          end,
        }).catch(() => setFailed(true));
      }}
    >
      <label>
        {t("source.planner.periods.name")}
        <input autoFocus value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="2026.2" />
      </label>
      <label>
        {t("source.planner.periods.start")}
        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      <label>
        {t("source.planner.periods.end")}
        <input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
      </label>
      {first && <p className={styles.periodHint}>{t("source.planner.periods.firstHint")}</p>}
      {failed && <p role="alert">{t("first.saveError")}</p>}
      <div className={styles.periodActions}>
        {onDelete && (
          <ConfirmDelete
            triggerLabel={t("source.planner.periods.delete")}
            label={t("source.planner.periods.delete")}
            question={t("source.planner.periods.deleteQuestion")}
            onConfirm={onDelete}
            wrapClassName={styles.periodDelete}
          />
        )}
        <button type="button" onClick={onCancel}>
          {t("common.cancel")}
        </button>
        <button type="submit" disabled={!valid || pending}>
          {t("common.save")}
        </button>
      </div>
    </form>
  );
}

function MateriaSection({
  disciplines,
  unitLabel,
  now,
  canConfigure,
  onAdd,
  onEdit,
  onDelete,
  t,
  nextColor,
  classCountOf,
  onOpenClasses,
  periods,
  notebook,
}: {
  disciplines: Discipline[];
  unitLabel: string;
  periods: PlannerPeriod[];
  now: (k: string) => string | null;
  canConfigure: boolean;
  onAdd: (d: Discipline) => void;
  onEdit: (k: string, p: DisciplinePatch) => void;
  onDelete: (k: string) => void;
  t: (k: string, o?: Record<string, unknown>) => string;
  nextColor: string;
  classCountOf: (k: string) => number;
  onOpenClasses: (k: string) => void;
  notebook: SubjectNotebook;
}) {
  const [newName, setNewName] = useState("");
  const matTeach = useLearned("planner-materia"); // 2c: the subject explainer retires and comes back on "?"
  const add = (e: FormEvent) => {
    e.preventDefault();
    const l = newName.trim();
    if (!l) return;
    onAdd({ key: "d" + Math.random().toString(36).slice(2, 8), label: l, color: nextColor });
    setNewName("");
  };
  if (!canConfigure && disciplines.length === 0) return null;
  return (
    <section className="pl-sec">
      <div className="pl-sec-head">
        <div className="pl-sec-label" role="heading" aria-level={2}>
          {unitLabel === t("source.planner.unit.discipline") ? t("source.planner.disciplines") : unitLabel}
        </div>
        {/* 2c: the side explainer retires and comes back via "?" (end of the always-visible explainer). */}
        {matTeach.teaching && disciplines.length > 0 && (
          <span className="pl-sec-note">{t("source.planner.materiaNote")}</span>
        )}
        {matTeach.learned && disciplines.length > 0 && (
          <button
            type="button"
            className="pl-help"
            aria-expanded={matTeach.reveal}
            aria-label={t("source.planner.materiaNote")}
            onClick={matTeach.toggleReveal}
          >
            ?
          </button>
        )}
      </div>
      {notebook.failed && <p role="alert">{t("first.saveError")}</p>}
      <div className="pl-materias">
        {disciplines.map((d) => (
          <MateriaCard
            key={d.key}
            d={d}
            now={now(d.key)}
            onEdit={onEdit}
            onDelete={onDelete}
            t={t}
            periods={periods}
            canConfigure={canConfigure}
            classCount={classCountOf(d.key)}
            onOpenClasses={() => onOpenClasses(d.key)}
            notebook={notebook}
          />
        ))}
        {canConfigure ? (
          <form className="pl-materia pl-materia--new" onSubmit={add}>
            <input
              className="pl-materia-input"
              maxLength={80}
              value={newName}
              placeholder={t("source.planner.discLabelPh")}
              aria-label={unitLabel}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button
              type="submit"
              className="pl-materia-addbtn"
              disabled={!newName.trim()}
              aria-label={t("source.planner.addDivision")}
            >
              {t("source.planner.addDivision")}
            </button>
          </form>
        ) : null}
      </div>
    </section>
  );
}

function MateriaCard({
  d,
  now,
  canConfigure,
  onEdit,
  onDelete,
  t,
  classCount,
  onOpenClasses,
  notebook,
  periods = [],
}: {
  d: Discipline;
  now: string | null;
  canConfigure: boolean;
  periods?: PlannerPeriod[];
  onEdit: (k: string, p: DisciplinePatch) => void;
  onDelete: (k: string) => void;
  t: (k: string, o?: Record<string, unknown>) => string;
  classCount: number;
  onOpenClasses: () => void;
  notebook: SubjectNotebook;
}) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(d.label);
  const save = () => {
    const l = label.trim();
    if (l) onEdit(d.key, { label: l });
    setEditing(false);
  };

  return (
    <div className="pl-materia" style={{ "--d": d.color } as CSSProperties}>
      <span className="pl-materia-bar" aria-hidden="true" />
      {editing ? (
        <input
          className="pl-materia-input pl-materia-input--edit"
          maxLength={80}
          aria-label={t("source.planner.editDivision")}
          autoFocus
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") setEditing(false);
          }}
          onBlur={save}
        />
      ) : (
        <span className="pl-materia-name" role="heading" aria-level={3}>
          {d.label}
        </span>
      )}
      {now && (
        <span className="pl-materia-now">
          {t("source.planner.materiaNowLabel")}: <span>{now}</span>
        </span>
      )}
      {/* G1 (refinement): end of the subject's bar + "X of Y": a scoreboard goes against the product's soul. The
         subject shows what is IN PROGRESS (pl-materia-now), content, not a meter. */}
      {canConfigure && (
        <div className="pl-materia-tools">
          {/* the subject's fixed times: always visible (never hover-only: there is no hover on touch) */}
          <button
            type="button"
            className="pl-materia-classes"
            onClick={onOpenClasses}
            aria-label={`${t("source.planner.classesLabel")} · ${d.label}`}
          >
            {t("source.planner.classesLabel")}
            {classCount > 0 && <b> {classCount}</b>}
          </button>
          <button
            type="button"
            className="pl-materia-classes"
            disabled={notebook.busy}
            onClick={() => void notebook.open(d)}
            aria-label={`${t(notebook.linked(d) ? "source.planner.notebookOpen" : "source.planner.notebookNew")} · ${d.label}`}
          >
            {t("writing.title")}
          </button>
          {/* Terms: move the subject between terms; "all" leaves it valid in any of them. */}
          {periods.length > 1 && (
            <select
              className={styles.periodSelect}
              aria-label={`${t("source.planner.periods.label")} · ${d.label}`}
              value={d.period ?? ""}
              onChange={(e) => onEdit(d.key, { period: e.target.value || null })}
            >
              <option value="">{t("source.planner.periods.all")}</option>
              {periods.map((period) => (
                <option key={period.id} value={period.id}>
                  {period.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="pl-materia-edit"
            aria-label={t("source.planner.editDivision")}
            onClick={() => {
              setLabel(d.label);
              setEditing(true);
            }}
          >
            <PenGlyph size={16} />
          </button>
          <ConfirmDelete
            triggerClassName="pl-materia-del"
            label={t("source.planner.deleteDivision")}
            question={t("source.planner.confirmDeleteDiscipline")}
            onConfirm={() => onDelete(d.key)}
          />
        </div>
      )}
    </div>
  );
}

// ── SMART ENTRY ──
/** Value of the "Create" item in the subject selector; never stored as a key. */
const NEW_DISCIPLINE = "__new__";

function SmartCadastro({
  disciplines,
  unitLabel,
  todayIso,
  onCreate,
  onCancel,
  t,
  items,
  weekOrder,
  onCreateDiscipline,
}: {
  disciplines: Discipline[];
  unitLabel: string;
  todayIso: string;
  items: SourceItem[];
  weekOrder: number[];
  onCreateDiscipline?: (name: string) => Promise<string>;
  onCreate: (
    what: string,
    discipline: string,
    exam: boolean,
    startIso: string,
    mode: RepeatMode,
    weekdays: number[],
    everyN: number,
  ) => void | Promise<void>;
  onCancel: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const shortDay = useShortDay();
  const [what, setWhat] = useState("");
  const [discipline, setDiscipline] = useState(disciplines[0]?.key ?? "");
  const [exam, setExam] = useState(false);
  const [date, setDate] = useState(todayIso);
  const [mode, setMode] = useState<RepeatMode>("once");
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [everyN, setEveryN] = useState(3);
  const [busy, setBusy] = useState(false);
  const [newDiscipline, setNewDiscipline] = useState("");
  const creatingDiscipline = discipline === NEW_DISCIPLINE;

  const preview = studySeriesDates(date, { mode, weekdays, everyN }, items, creatingDiscipline ? "" : discipline);
  // An activity without a date shows nowhere but in "manage dates": no Timeline, Calendar or Today.
  const ready = what.trim() !== "" && date !== "" && !busy && (!creatingDiscipline || newDiscipline.trim() !== "");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const key = creatingDiscipline && onCreateDiscipline ? await onCreateDiscipline(newDiscipline) : discipline;
      await onCreate(what.trim(), key, exam, date, mode, weekdays, everyN);
    } finally {
      setBusy(false);
    }
  };
  const toggleDay = (d: number) => setWeekdays((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d]));
  const modes: { m: RepeatMode; sub: string }[] = [
    { m: "once", sub: t("source.planner.repeatOnceSub") },
    { m: "weekly", sub: t("source.planner.repeatWeeklySub") },
    { m: "everyN", sub: t("source.planner.repeatEveryNSub") },
    { m: "spaced", sub: t("source.planner.repeatSpacedSub") },
  ];
  const count = mode === "spaced" ? preview.length - 1 : preview.length;

  return (
    <form className="pl-cad" onSubmit={submit}>
      <h2 className={styles.editorTitle}>{t("source.planner.newActivity")}</h2>

      <label className="pl-cad-field">
        <span className="pl-cad-lbl">{t("source.planner.activityWhat")}</span>
        <input
          className="pl-cad-input"
          autoFocus
          value={what}
          placeholder={t("source.planner.activityWhatPh")}
          onChange={(e) => setWhat(e.target.value)}
        />
      </label>

      <div className="pl-cad-row">
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{unitLabel}</span>
          <Select
            className="pl-cad-input eut-dropdown-field"
            ariaLabel={unitLabel}
            value={discipline}
            options={[
              { value: "", label: t("source.planner.noDivision") },
              ...disciplines.map((d) => ({ value: d.key, label: d.label })),
              ...(onCreateDiscipline ? [{ value: NEW_DISCIPLINE, label: t("source.planner.newDivisionOption") }] : []),
            ]}
            onChange={setDiscipline}
          />
          {creatingDiscipline && (
            <input
              className="pl-cad-input"
              maxLength={80}
              autoFocus
              value={newDiscipline}
              aria-label={unitLabel}
              placeholder={unitLabel}
              onChange={(e) => setNewDiscipline(e.target.value)}
            />
          )}
        </label>
        <div className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.activityType")}</span>
          <div className="pl-cad-type">
            <button type="button" data-on={!exam ? "1" : "0"} onClick={() => setExam(false)}>
              {t("source.planner.typeStudy")}
            </button>
            <button type="button" data-on={exam ? "1" : "0"} onClick={() => setExam(true)}>
              {t("source.planner.typeExam")}
            </button>
          </div>
        </div>
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.activityWhen")}</span>
          <input
            type="date"
            className="pl-cad-input pl-cad-date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      </div>

      <span className="pl-cad-lbl">{t("source.planner.repeatLabel")}</span>
      <div className="pl-cad-modes">
        {modes.map(({ m, sub }) => (
          <button
            key={m}
            type="button"
            className="pl-cad-mode"
            aria-pressed={mode === m}
            data-on={mode === m ? "1" : "0"}
            onClick={() => setMode(m)}
          >
            <span className="pl-cad-mode-name">{t(`source.planner.repeat.${m}`)}</span>
            <span className="pl-cad-mode-sub">{m === "spaced" ? t("source.planner.repeatSpacedSub") : sub}</span>
          </button>
        ))}
      </div>
      {mode === "weekly" && (
        <div className="pl-cad-days" role="group" aria-label={t("source.planner.classDay")}>
          {weekOrder.map((wd) => (
            <button
              key={wd}
              type="button"
              aria-pressed={weekdays.includes(wd)}
              data-on={weekdays.includes(wd) ? "1" : "0"}
              onClick={() => toggleDay(wd)}
            >
              {t(`calendar.weekdayShort.${wd}`)}
            </button>
          ))}
        </div>
      )}
      {mode === "everyN" && (
        <label className="pl-cad-everyn">
          <span>{t("source.planner.repeat.everyN")}</span>
          <input
            type="number"
            min={1}
            max={60}
            value={everyN}
            onChange={(e) => setEveryN(Math.max(1, Number(e.target.value)))}
          />{" "}
          {t("source.planner.days")}
        </label>
      )}

      {mode !== "spaced" && count > 1 && (
        <div className="pl-cad-spaced">
          <p className="pl-cad-spaced-explain">{t("source.planner.previewLead", { count })}</p>
          <div className="pl-cad-spaced-chips">
            {preview.slice(0, 12).map((iso) => (
              <span key={iso} className="pl-cad-chip">
                {shortDay(iso)}
              </span>
            ))}
            {preview.length > 12 && <span className="pl-cad-chip">+{preview.length - 12}</span>}
          </div>
        </div>
      )}

      {mode === "spaced" && (
        <div className="pl-cad-spaced">
          <p className="pl-cad-spaced-explain">{t("source.planner.spacedExplain")}</p>
          <div className="pl-cad-spaced-chips">
            {preview.map((iso, i) => (
              <span key={iso} className="pl-cad-chip" data-base={i === 0 ? "1" : "0"}>
                <b>{i === 0 ? t("source.planner.review0") : `d+${[0, 1, 3, 7, 14, 30][i]}`}</b> {shortDay(iso)}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="pl-cad-actions">
        <button type="submit" className="pl-cad-create" disabled={!ready}>
          {mode === "spaced"
            ? t("source.planner.createSpaced", { count })
            : count > 1
              ? t("source.planner.createN", { count })
              : t("source.planner.createOne")}
        </button>
        <button type="button" className="pl-cad-cancel" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}

// -- WEEK TIMETABLE --
// The visual reading of the fixed times: days in columns, periods in rows: the SAME morning/afternoon/evening scale
// as the rest of the app. No editing here: the time belongs to the subject, and having two places to edit means
// having two times that will disagree someday.
function TimetableSection({
  classes,
  discByKey,
  weekOrder,
  temporal,
  language,
  t,
  headerAction,
  onOpenClasses,
  onAddInCell,
}: {
  classes: ClassSlot[];
  discByKey: Map<string, Discipline>;
  weekOrder: number[];
  temporal: TemporalPreferences;
  language: string;
  t: (k: string, o?: Record<string, unknown>) => string;
  headerAction?: ReactNode;
  onOpenClasses?: (k: string) => void;
  onAddInCell?: (weekday: number, moment: Moment) => void;
}) {
  // A period with no classes does not become an empty band: someone without evening classes does not need to look
  // at a blank "evening" row every day. An empty timetable shows all three, otherwise there would be nowhere to tap
  // to start.
  const moments = classMomentsForGrid(classes, Boolean(onAddInCell));

  // Phone: the 7-column grid does NOT fit. It measured 808px of minimum width inside 370 and became a SIDEWAYS
  // scroll track: four weekdays hidden behind a gesture nobody guesses on a page that scrolls down (the same
  // complaint that removed the section strip from Tasks on 2026-08-17). Here the week turns: the seven days as
  // visible chips (they fit: 7×46px in 390), and below, the chosen day vertically. No day is hidden, and the cell
  // content gets the screen width instead of a squeezed 6.75rem. The grid needs 50.5rem; before reaching that width
  // the columns are already too narrow for a readable title. The vertical week kicks in BEFORE any word turns into
  // single letters.
  const narrow = useMediaQuery("(max-width: 53rem)");
  const hoje = new Date().getDay();
  const [diaAberto, setDiaAberto] = useState<number>(() => (weekOrder.includes(hoje) ? hoje : (weekOrder[0] ?? 0)));
  const dia = weekOrder.includes(diaAberto) ? diaAberto : (weekOrder[0] ?? 0);

  const celula = (wd: number, m: Moment) => (
    <div className="pl-grade-cell">
      {classesInCell(classes, wd, m).map((c) => {
        const disc = discByKey.get(c.discipline);
        const content = (
          <>
            <span className="pl-grade-time">{formatClockRange(c.start, c.end, language, temporal)}</span>
            {disc && <span className="pl-grade-name">{disc.label}</span>}
            {c.room && <span className="pl-grade-room">{c.room}</span>}
          </>
        );
        return onOpenClasses ? (
          <button
            key={c.id}
            type="button"
            className="pl-grade-class"
            style={{ "--d": disc?.color ?? "var(--accent)" } as CSSProperties}
            onClick={() => onOpenClasses(c.discipline)}
          >
            {content}
          </button>
        ) : (
          <div key={c.id} className="pl-grade-class" style={{ "--d": disc?.color ?? "var(--accent)" } as CSSProperties}>
            {content}
          </div>
        );
      })}
      {/* the cell is the door: tapping here creates the class (and the subject, if it does not exist yet) */}
      {onAddInCell && (
        <button
          type="button"
          className="pl-grade-add"
          onClick={() => onAddInCell(wd, m)}
          aria-label={`${t("source.planner.addClass")} · ${t(`calendar.weekdayShort.${wd}`)} · ${t(`today.moment.${m}`)}`}
        >
          +
        </button>
      )}
    </div>
  );

  if (narrow) {
    return (
      <section className="pl-sec">
        <div className="pl-sec-head pl-grade-head">
          <div className="pl-sec-label" role="heading" aria-level={2}>
            {t("source.planner.timetableLabel")}
          </div>

          {headerAction && <span className="pl-grade-head-action">{headerAction}</span>}
        </div>
        <div className="pl-week-days" role="tablist" aria-label={t("source.planner.timetableLabel")}>
          {weekOrder.map((wd) => (
            <button
              key={wd}
              type="button"
              role="tab"
              aria-selected={wd === dia}
              className="pl-week-day"
              data-on={wd === dia ? "1" : "0"}
              data-hoje={wd === hoje ? "1" : "0"}
              onClick={() => setDiaAberto(wd)}
            >
              {t(`calendar.weekdayShort.${wd}`)}
            </button>
          ))}
        </div>
        <div className="pl-week-body">
          {moments.map((m) => (
            <div className="pl-week-row" key={m}>
              <span className="pl-grade-moment pl-week-moment">{t(`today.moment.${m}`)}</span>
              {celula(dia, m)}
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="pl-sec">
      <div className="pl-sec-head pl-grade-head">
        <div className="pl-sec-label" role="heading" aria-level={2}>
          {t("source.planner.timetableLabel")}
        </div>

        {headerAction && <span className="pl-grade-head-action">{headerAction}</span>}
      </div>
      <div className="pl-grade-scroll">
        <div className="pl-grade" style={{ "--cols": weekOrder.length } as CSSProperties}>
          <span className="pl-grade-corner" aria-hidden="true" />
          {weekOrder.map((wd) => (
            <span key={`h${wd}`} className="pl-grade-dayhead">
              {t(`calendar.weekdayShort.${wd}`)}
            </span>
          ))}
          {moments.map((m) => (
            <Fragment key={m}>
              <span className="pl-grade-moment">{t(`today.moment.${m}`)}</span>
              {weekOrder.map((wd) => (
                <Fragment key={`${m}-${wd}`}>{celula(wd, m)}</Fragment>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
    </section>
  );
}

// -- CREATE VIA TIMETABLE: the subject can be born together with the time --
// The other way in. Someone building the term thinks "Tuesday morning is Calculus", not "first I register the
// subject, then come back and say the time".
function GradeCellForm({
  disciplines,
  unitLabel,
  weekday,
  moment,
  language,
  region,
  t,
  onCreate,
  onCancel,
}: {
  disciplines: Discipline[];
  unitLabel: string;
  weekday: number;
  moment: Moment;
  language: string;
  region?: string | null;
  t: (k: string, o?: Record<string, unknown>) => string;
  onCreate: (input: {
    disciplineKey: string;
    newName: string;
    start: string;
    end: string;
    room: string;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  // time suggested by the tapped cell's period: obvious guess, editable before saving
  const START_OF: Record<Moment, string> = { manha: "08:00", tarde: "14:00", noite: "19:00" };
  const END_OF: Record<Moment, string> = { manha: "10:00", tarde: "16:00", noite: "21:00" };
  const [disciplineKey, setDisciplineKey] = useState("");
  const [newName, setNewName] = useState("");
  const [start, setStart] = useState(START_OF[moment]);
  const [end, setEnd] = useState(END_OF[moment]);
  const [room, setRoom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const dayName = new Intl.DateTimeFormat(localeWithRegion(language, region), {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2024, 0, 7 + weekday)));
  const naming = disciplineKey === "";
  const validTime = start.length > 0 && (end.length === 0 || end > start);
  const ready = (naming ? newName.trim().length > 0 : true) && validTime;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(false);
    try {
      await onCreate({ disciplineKey, newName, start, end, room });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="pl-cad" onSubmit={submit}>
      <div className="pl-cad-head">
        {dayName} · {t(`today.moment.${moment}`)}
      </div>

      <label className="pl-cad-field">
        <span className="pl-cad-lbl">{unitLabel}</span>
        {disciplines.length > 0 && (
          <Select
            className="pl-cad-input eut-dropdown-field"
            ariaLabel={unitLabel}
            value={disciplineKey}
            options={[
              { value: "", label: t("source.planner.newDivisionOption") },
              ...disciplines.map((d) => ({ value: d.key, label: d.label })),
            ]}
            onChange={setDisciplineKey}
          />
        )}
        {naming && (
          <input
            className="pl-cad-input"
            autoFocus
            value={newName}
            maxLength={80}
            placeholder={t("source.planner.addDivision")}
            aria-label={unitLabel}
            onChange={(e) => setNewName(e.target.value)}
          />
        )}
      </label>

      <div className="pl-classform">
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.classStart")}</span>
          <input type="time" className="pl-cad-input" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.classEnd")}</span>
          <input type="time" className="pl-cad-input" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.classRoom")}</span>
          <input
            className="pl-cad-input"
            value={room}
            maxLength={80}
            placeholder={t("source.planner.classRoomPh")}
            onChange={(e) => setRoom(e.target.value)}
          />
        </label>
      </div>

      <p className="pl-cad-spaced-explain">{t("source.planner.newClassHint")}</p>
      {error && <p role="alert">{t("timetable.error")}</p>}
      <div className="pl-cad-actions">
        <button type="submit" className="pl-cad-create" disabled={!ready || busy}>
          {t("source.planner.addClass")}
        </button>
        <button type="button" className="pl-cad-cancel" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}

// -- TIMES OF A SUBJECT (the only edit door of the timetable) --
function ClassEditor({
  discipline,
  slots,
  defaultWeekday,
  weekOrder,
  temporal,
  language,
  t,
  onAdd,
  onDelete,
  onClose,
}: {
  discipline: Discipline;
  slots: ClassSlot[];
  defaultWeekday: number;
  weekOrder: number[];
  temporal: TemporalPreferences;
  language: string;
  t: (k: string, o?: Record<string, unknown>) => string;
  onAdd: (weekday: number, start: string, end: string, room: string) => void | Promise<unknown>;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const [weekday, setWeekday] = useState(String(defaultWeekday));
  const [start, setStart] = useState("08:00");
  const [end, setEnd] = useState("10:00");
  const [room, setRoom] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  // Day name in the account's language, without a new key: 2024-01-07 was a Sunday.
  const dayName = (wd: number) =>
    new Intl.DateTimeFormat(localeWithRegion(language, temporal.region), {
      weekday: "long",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(2024, 0, 7 + wd)));

  const ordered = weekOrder.flatMap((wd) => classesOnWeekday(slots, wd));
  const validTime = start.length > 0 && (end.length === 0 || end > start);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!validTime || saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await onAdd(Number(weekday), start, end, room);
      setRoom("");
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="pl-cad">
      <div className="pl-cad-head">{discipline.label}</div>
      {/* The list exists from the first time slot: empty, it shows it is a LIST that grows. Without this, the
         form alone seemed to accept only one time slot. */}
      <p className="pl-cad-spaced-explain">{t("source.planner.classesHint")}</p>

      {ordered.length === 0 ? (
        <p className="pl-empty-soft">{t("source.planner.classesNone")}</p>
      ) : (
        <ul className="pl-classlist">
          {ordered.map((c) => (
            <li key={c.id} className="pl-classrow" style={{ "--d": discipline.color } as CSSProperties}>
              <span className="pl-classrow-day">{dayName(c.weekday)}</span>
              <span className="pl-classrow-time">{formatClockRange(c.start, c.end, language, temporal)}</span>
              {c.room && <span className="pl-classrow-room">{c.room}</span>}
              <ConfirmDelete
                triggerClassName="pl-classrow-del"
                label={t("source.planner.deleteClass")}
                question={t("source.planner.confirmDeleteClass")}
                onConfirm={() => onDelete(c.id)}
              />
            </li>
          ))}
        </ul>
      )}

      <form className="pl-classform" onSubmit={add}>
        <div className="pl-classform-title">
          {t(ordered.length > 0 ? "source.planner.addAnotherClass" : "source.planner.addClass")}
        </div>
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.classDay")}</span>
          <Select
            className="pl-cad-input eut-dropdown-field"
            ariaLabel={t("source.planner.classDay")}
            value={weekday}
            options={weekOrder.map((wd) => ({ value: String(wd), label: dayName(wd) }))}
            onChange={setWeekday}
          />
        </label>
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.classStart")}</span>
          <input type="time" className="pl-cad-input" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.classEnd")}</span>
          <input type="time" className="pl-cad-input" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.classRoom")}</span>
          <input
            className="pl-cad-input"
            value={room}
            maxLength={80}
            placeholder={t("source.planner.classRoomPh")}
            onChange={(e) => setRoom(e.target.value)}
          />
        </label>
        <div className="pl-cad-actions">
          <button type="submit" className="pl-cad-create" disabled={!validTime || saving}>
            {t(saving ? "common.loading" : "source.planner.addClass")}
          </button>
          <button type="button" className="pl-cad-cancel" disabled={saving} onClick={onClose}>
            {t("common.done")}
          </button>
        </div>
      </form>
      {saveError && <p role="alert">{t("source.changeError")}</p>}
    </div>
  );
}

// -- CALENDAR (month) --
function CalendarMonth({
  items,
  discByKey,
  today,
  t,
  i18n,
  temporal,
}: {
  items: SourceItem[];
  discByKey: Map<string, Discipline>;
  today: Date;
  t: (k: string, o?: Record<string, unknown>) => string;
  i18n: { language: string };
  temporal: TemporalPreferences;
}) {
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const todayIso = isoDay(today);
  const byDate = useMemo(() => {
    const m = new Map<string, SourceItem[]>();
    for (const it of items) {
      const d = strOf(it.payload.date);
      if (!d) continue;
      const l = m.get(d) ?? [];
      l.push(it);
      m.set(d, l);
    }
    return m;
  }, [items]);

  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const startOffset = (first.getDay() + 6) % 7; // seg=0
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(isoDay(new Date(month.getFullYear(), month.getMonth(), d)));
  while (cells.length % 7 !== 0) cells.push(null);

  const monthTitle = formatCalendarMonth(month, i18n.language, temporal);
  const dow = ["1", "2", "3", "4", "5", "6", "0"];

  return (
    <div className="pl-cal">
      <div className="pl-cal-head">
        <button
          type="button"
          className="pl-cal-nav"
          aria-label={t("source.planner.prevMonth")}
          onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
        >
          ‹
        </button>
        <span className="pl-cal-title">{monthTitle}</span>
        <button
          type="button"
          className="pl-cal-nav"
          aria-label={t("source.planner.nextMonth")}
          onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
        >
          ›
        </button>
      </div>
      <div className="pl-cal-dow">
        {dow.map((d) => (
          <span key={d}>{t(`calendar.weekdayShort.${d}`)}</span>
        ))}
      </div>
      <div className="pl-cal-grid">
        {cells.map((iso, idx) => {
          if (!iso) return <div key={idx} className="pl-cal-cell pl-cal-cell--empty" />;
          const its = byDate.get(iso) ?? [];
          const dots = [
            ...new Set(its.map((it) => discByKey.get(strOf(it.payload.discipline))?.color ?? "var(--accent)")),
          ].slice(0, 4);
          const exams = its.filter((it) => it.payload.exam);
          return (
            <div key={idx} className="pl-cal-cell" data-today={iso === todayIso ? "1" : "0"}>
              <span className="pl-cal-n">{dateFromIso(iso).getDate()}</span>
              {exams.length > 0 && (
                <span
                  className="pl-cal-exam"
                  role="img"
                  aria-label={t("source.planner.exam")}
                  title={t("source.planner.exam")}
                >
                  <span className="pl-cal-exam-label" aria-hidden="true">
                    {t("source.planner.exam")}
                  </span>
                  <span className="pl-cal-exam-symbol" aria-hidden="true">
                    !
                  </span>
                </span>
              )}
              {dots.length > 0 && (
                <span className="pl-cal-dots">
                  {dots.map((c, i) => (
                    <i key={i} style={{ background: c }} />
                  ))}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <p className="pl-cal-legend">{t("source.planner.calLegend")}</p>
    </div>
  );
}

// -- MANAGEMENT (Edit): reschedule/rename/delete items --
function PlannerManage({
  source,
  disciplines,
  unitLabel,
  onEditItem,
  onDeleteItem,
  t,
}: {
  source: SourceWithItems;
  disciplines: Discipline[];
  unitLabel: string;
  onEditItem: (id: string, payload: Record<string, unknown>, title: string) => void | Promise<void>;
  onDeleteItem: (id: string) => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const dated = source.items
    .filter((i) => !i.hidden && typeof i.payload.date === "string")
    .sort((a, b) => strOf(a.payload.date).localeCompare(strOf(b.payload.date)));
  if (dated.length === 0) return null;
  return (
    <section className="pl-sec">
      <div className="pl-sec-label" role="heading" aria-level={2}>
        {t("source.planner.manageHead")}
      </div>
      <ul className="pl-mlist">
        {dated.map((it) => (
          <ManageRow
            key={it.id}
            item={it}
            disciplines={disciplines}
            unitLabel={unitLabel}
            onSave={(p, ti) => onEditItem(it.id, p, ti)}
            onDelete={() => onDeleteItem(it.id)}
            t={t}
          />
        ))}
      </ul>
    </section>
  );
}

function ManageRow({
  item,
  disciplines,
  unitLabel,
  onSave,
  onDelete,
  t,
  initiallyEditing = false,
  onCancel,
}: {
  item: SourceItem;
  disciplines: Discipline[];
  unitLabel: string;
  onSave: (p: Record<string, unknown>, title: string) => void | Promise<void>;
  onDelete: () => void;
  initiallyEditing?: boolean;
  onCancel?: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const shortDay = useShortDay();
  const [editing, setEditing] = useState(initiallyEditing);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [date, setDate] = useState(strOf(item.payload.date));
  const [discipline, setDiscipline] = useState(strOf(item.payload.discipline));
  const [exam, setExam] = useState(!!item.payload.exam);
  const start = () => {
    setTitle(item.title);
    setDate(strOf(item.payload.date));
    setDiscipline(strOf(item.payload.discipline));
    setExam(!!item.payload.exam);
    setEditing(true);
  };
  const cancel = () => {
    if (onCancel) onCancel();
    else setEditing(false);
  };
  const save = async () => {
    const ti = title.trim();
    if (!ti || !date || saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await onSave({ ...item.payload, date, discipline, exam }, ti);
      setEditing(false);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <li className="pl-mitem pl-mitem--edit">
        <label className="pl-cad-field">
          <span className="pl-cad-lbl">{t("source.planner.activityWhat")}</span>
          <input
            className="pl-cad-input"
            maxLength={280}
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
              if (e.key === "Escape") cancel();
            }}
          />
        </label>
        <div className="pl-mrow">
          <input
            type="date"
            className="pl-cad-input pl-cad-date"
            value={date}
            aria-label={t("source.planner.taskDate")}
            onChange={(e) => setDate(e.target.value)}
          />
          <Select
            className="pl-cad-input eut-dropdown-field"
            ariaLabel={unitLabel}
            value={discipline}
            options={[
              { value: "", label: t("source.planner.noDivision") },
              ...disciplines.map((dd) => ({ value: dd.key, label: dd.label })),
            ]}
            onChange={setDiscipline}
          />
          <label className="pl-mexam">
            <input type="checkbox" checked={exam} onChange={(e) => setExam(e.target.checked)} />
            {t("source.planner.exam")}
          </label>
          {exam && isNativeApp() && <MuteToggle itemKey={muteKey("study", item.id)} />}
          <button
            type="button"
            className="pl-cad-create"
            disabled={saving || !title.trim() || !date}
            onClick={() => void save()}
          >
            {t("common.save")}
          </button>
          <button type="button" className="pl-cad-cancel" onClick={cancel}>
            {t("common.cancel")}
          </button>
          <ConfirmDelete triggerClassName="pl-mitem-del" label={t("source.deleteItem")} onConfirm={onDelete} />
        </div>
        {saveError && <p role="alert">{t("tasks.saveError")}</p>}
      </li>
    );
  }
  return (
    <li className="pl-mitem">
      <span className="pl-mitem-date">
        {item.payload.date ? shortDay(strOf(item.payload.date)) : t("source.planner.noDate")}
      </span>
      <button
        type="button"
        className="pl-mitem-title pl-mitem-titlebtn"
        title={t("source.planner.editTask")}
        onClick={start}
      >
        {item.title}
      </button>
      <button type="button" className="pl-mitem-edit" aria-label={t("source.planner.editTask")} onClick={start}>
        <PenGlyph size={16} />
      </button>
      <ConfirmDelete triggerClassName="pl-mitem-del" label={t("source.deleteItem")} onConfirm={onDelete} />
    </li>
  );
}

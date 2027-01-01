// src/features/cycle/CycleView.tsx: `cycle` source: a routine that cycles over N weeks (default 4).
//
// H3: Home stopped being a SPREADSHEET. Before: N weeks stacked × 7 days, each day repeating its tasks as tags (a
// "Cozinha · Diária" appeared 28×). Now, mirroring the Rhythm MATRIX (Block H2): ONE week at a time, one ROW per
// task × 7 days: the recurring one is drawn only once (daily = 1 row with 7 cells, not 7 tags). The current week is
// home (highlighted); a navigator walks through the cycle weeks. Past and today can be checked retroactively (the
// not-done flow); the future is an inert preview (a cleaning that has not happened yet is not crossed out in
// advance). The check is by date (engine source_key) → perfect mirror of Today and per-day persistence.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { getItemsForDate, cycleOfDate, cycleWeeksOf, CYCLE_EPOCH } from "@shared/engines";
import { withoutPause } from "@shared/routinePause";
import type { SourceItem } from "@shared/types";
import { useAddItem, useDeleteItem, useUpdateItem, useUpdateSource, type SourceWithItems } from "@/lib/sources";
import { useDoneKeys, useToggleCompletion } from "@/lib/completion";
import { useMarkAuthor } from "@/lib/whoMarked";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { SourceEmpty } from "@/components/SourceEmpty";
import { addDays, mondayOf, sameDay, fmtDM } from "@/lib/dates";
import { useToday } from "@/lib/useToday";
import { PenGlyph } from "@/components/PenGlyph";
import "./cycle.css";

const FREQS = ["diaria", "semanal", "quinzenal", "mensal"] as const;
const DOWS = [1, 2, 3, 4, 5, 6, 0]; // Monday → Sunday

// #15: Routine flavors: the SAME cycle engine, re-themed. Home is the suggested default, not the
// only one (research: BasicBeauty/Tody/skincare prove "one engine, several flavors"). Each pill names + colors the
// source; it does NOT seed items (a stranger's routine would leak into Today, Block D).
const CYCLE_FLAVORS = [
  { id: "casa", color: "var(--cat-2)" },
  { id: "autocuidado", color: "var(--cat-4)" },
  { id: "beleza", color: "var(--cat-6)" },
  { id: "pets", color: "var(--cat-3)" },
] as const;

/**
 * Theming shortcut in the empty state: one click names + colors + marks the flavor (config.flavor). Lives only in
 * the empty state (source freshly created as "Rotina"); then disappears, and renaming/recoloring remains in Edit.
 */
function CycleFlavors({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const updateSource = useUpdateSource();
  const current = typeof source.config.flavor === "string" ? source.config.flavor : "";
  const pick = (f: (typeof CYCLE_FLAVORS)[number]) =>
    updateSource.mutate({
      id: source.id,
      title: t(`cycle.flavor.${f.id}`),
      color: f.color,
      config: { ...source.config, flavor: f.id },
    });
  return (
    <div className="cyc-flavors">
      <span className="cyc-flavors-lbl">{t("cycle.flavorLabel")}</span>
      <div className="cyc-flavors-row">
        {CYCLE_FLAVORS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="cyc-flavor-opt"
            data-on={current === f.id ? "1" : "0"}
            style={{ "--flavor-accent": f.color } as CSSProperties}
            onClick={() => pick(f)}
          >
            {t(`cycle.flavor.${f.id}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
const WEEK_MIN = 1;
// selector of N weeks of the cycle (T13/#27: previously locked at 4, then at 6). 6 killed longer household cycles:
// air filter, seasonal care, a couple's rotations. 13 weeks (~1 quarter) covers that design; automatic intervals
// follow their own timeline and do not change just because the cycle grew.
const WEEK_MAX = 13;

const freqOf = (it?: SourceItem) => {
  const f = it?.payload.freq;
  return typeof f === "string" && (FREQS as readonly string[]).includes(f) ? f : "semanal";
};

type RepeatMode = "weekly" | "biweekly" | "fourWeekly" | "specific";

const repeatModeOf = (it: SourceItem, weeks: number): RepeatMode => {
  if (cycleWeeksOf(it.payload.cycle, weeks).length > 0) return "specific";
  const freq = freqOf(it);
  if (freq === "quinzenal") return "biweekly";
  if (freq === "mensal") return "fourWeekly";
  return "weekly";
};

const freqForRepeat = (repeat: RepeatMode, allDays: boolean): string => {
  if (repeat === "biweekly") return "quinzenal";
  if (repeat === "fourWeekly") return "mensal";
  return allDays ? "diaria" : "semanal";
};

const cadenceKeyOf = (it: SourceItem, weeks: number): string =>
  cycleWeeksOf(it.payload.cycle, weeks).length > 0 ? "especifica" : freqOf(it);

/** Days of a task. List = the days; scalar = legacy; empty = every day (rule of `hitsDow`). */
const dowsOf = (it: SourceItem): number[] => {
  const d = it.payload.dow;
  if (d == null || d === "") return [];
  return (Array.isArray(d) ? d : [d]).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
};

/** Sorts by earliest day of the week (Mon→Sun). "Every day" comes first. */
const dowRank = (it: SourceItem): number => {
  const ds = dowsOf(it);
  if (ds.length === 0) return -1;
  return Math.min(...ds.map((d) => (d + 6) % 7));
};

type TFn = (k: string, o?: Record<string, unknown>) => string;

/** "Seg·Qua·Sex", or "todo dia" when no day was lit. */
const daysLabel = (t: TFn, it: SourceItem): string => {
  if (freqOf(it) === "diaria") return t("cycle.everyDay");
  const ds = dowsOf(it);
  if (ds.length === 0) return t("cycle.everyDay");
  return DOWS.filter((d) => ds.includes(d))
    .map((d) => t(`calendar.weekdayShort.${d}`))
    .join("·");
};

/**
 * Day chips: the SAME language as the Rhythm (`src-wl-day-chip` in SourcePage), and now the same capability:
 * lighting several. It was a `<select>` of ONE day, which is why household tasks got moved into the Rhythm. None
 * lit = every day.
 */
function DayChips({
  days,
  onToggle,
  onClear,
  t,
}: {
  days: Set<number>;
  onToggle: (d: number) => void;
  onClear: () => void;
  t: TFn;
}) {
  return (
    <div className="cyc-days-wrap">
      <button type="button" className="cyc-day-all" aria-pressed={days.size === 0} onClick={onClear}>
        {t("cycle.everyDay")}
      </button>
      <div className="cyc-days" role="group" aria-label={t("cycle.fieldDays")}>
        {DOWS.map((d) => (
          <button key={d} type="button" className="cyc-day-chip" aria-pressed={days.has(d)} onClick={() => onToggle(d)}>
            {t(`calendar.weekdayShort.${d}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

const toggleIn = (set: Set<number>, d: number) => {
  const next = new Set(set);
  if (next.has(d)) next.delete(d);
  else next.add(d);
  return next;
};

const selectedDaysLabel = (t: TFn, days: Set<number>): string =>
  days.size === 0
    ? t("cycle.everyDay")
    : DOWS.filter((d) => days.has(d))
        .map((d) => t(`calendar.weekdayShort.${d}`))
        .join(" · ");

const repeatLabel = (t: TFn, repeat: RepeatMode, selectedWeeks: Set<number>): string => {
  if (repeat === "specific") {
    const list = [...selectedWeeks].sort((a, b) => a - b).join(" · ");
    return list ? t("cycle.onWeeks", { weeks: list }) : t("cycle.pickWeekHint");
  }
  if (repeat === "biweekly") return t("cycle.autoEvery", { count: 2 });
  if (repeat === "fourWeekly") return t("cycle.autoEvery", { count: 4 });
  return t("cycle.everyWeek");
};

function RepeatControls({
  days,
  setDays,
  repeat,
  setRepeat,
  selectedWeeks,
  setSelectedWeeks,
  weeks,
  t,
}: {
  days: Set<number>;
  setDays: (value: Set<number>) => void;
  repeat: RepeatMode;
  setRepeat: (value: RepeatMode) => void;
  selectedWeeks: Set<number>;
  setSelectedWeeks: (value: Set<number>) => void;
  weeks: number;
  t: TFn;
}) {
  const repeatOptions: Array<{ value: RepeatMode; label: string }> = [
    { value: "weekly", label: t("cycle.everyWeek") },
    { value: "biweekly", label: t("cycle.autoEvery", { count: 2 }) },
    { value: "fourWeekly", label: t("cycle.autoEvery", { count: 4 }) },
    { value: "specific", label: t("cycle.specificWeeks") },
  ];
  return (
    <>
      <div className="cyc-field-group">
        <span className="cyc-field-label">{t("cycle.fieldDays")}</span>
        <DayChips days={days} onToggle={(d) => setDays(toggleIn(days, d))} onClear={() => setDays(new Set())} t={t} />
      </div>
      <div className="cyc-field-group">
        <span className="cyc-field-label">{t("cycle.fieldWhen")}</span>
        <div className="cyc-repeat-options" role="radiogroup" aria-label={t("cycle.fieldWhen")}>
          {repeatOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              className="cyc-repeat-option"
              role="radio"
              aria-checked={repeat === option.value}
              onClick={() => setRepeat(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      {repeat === "specific" && (
        <div className="cyc-specific-weeks">
          <span className="cyc-field-label">{t("cycle.specificWeeks")}</span>
          <div className="cyc-weeks-seg" role="group" aria-label={t("cycle.specificWeeks")}>
            {Array.from({ length: weeks }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                className="cyc-weeks-opt"
                aria-pressed={selectedWeeks.has(n)}
                data-selected={selectedWeeks.has(n) ? "1" : "0"}
                onClick={() => setSelectedWeeks(toggleIn(selectedWeeks, n))}
              >
                {n}
              </button>
            ))}
          </div>
          {selectedWeeks.size === 0 && <span className="cyc-specific-hint">{t("cycle.pickWeekHint")}</span>}
        </div>
      )}
      <p className="cyc-add-summary">
        {t("cycle.repeatSummary", { days: selectedDaysLabel(t, days), cadence: repeatLabel(t, repeat, selectedWeeks) })}
      </p>
    </>
  );
}

/** Label of the week relative to today's: past / this / next / N ago / in N. */
function weekRel(t: TFn, diff: number): string {
  if (diff === 0) return t("cycle.relThis");
  if (diff === -1) return t("cycle.relLast");
  if (diff === 1) return t("cycle.relNext");
  if (diff < 0) return t("cycle.relAgo", { n: -diff });
  return t("cycle.relIn", { n: diff });
}

export function CycleView({ source }: { source: SourceWithItems }) {
  const { t, i18n } = useTranslation();
  const { data: doneKeys } = useDoneKeys("");
  const toggle = useToggleCompletion("");
  // FC1: a shared source shows WHO checked: ✓ is mine; initial in the circle is another member's
  const markAuthor = useMarkAuthor(source, "");

  const weeks = Math.max(1, Number(source.config.cycle_weeks ?? 4));
  const epoch = typeof source.config.epoch === "string" ? source.config.epoch : CYCLE_EPOCH;

  const today = useToday();
  const baseMon = mondayOf(today);

  // Cycle navigation: 0 = THIS week (home). Past (checkable retroactively) up to one cycle back; future (preview)
  // until the cycle ahead closes; beyond that the week repeats (it is a cycle).
  const [weekOffset, setWeekOffset] = useState(0);
  // ghost row "+ task" (common use): opens the add form
  const [adding, setAdding] = useState(false);
  // phase 2 of the end of Edit (2026-07-25): the manager (N weeks + list) is a quiet DISCLOSURE
  const [manage, setManage] = useState(false);
  const minOffset = -weeks;
  const maxOffset = weeks - 1;
  const offset = Math.min(maxOffset, Math.max(minOffset, weekOffset));

  const wMon = useMemo(() => addDays(baseMon, offset * 7), [baseMon, offset]);
  const wSun = addDays(wMon, 6);
  const cyc = cycleOfDate(wMon, epoch, weeks);

  // The focused week, assembled by the ENGINE: each day with its rows (source_key ready).
  const days = useMemo(
    () =>
      DOWS.map((_, dd) => {
        const date = addDays(wMon, dd);
        return { date, dow: date.getDay(), lines: getItemsForDate(withoutPause(source), source.items, date) };
      }),
    [wMon, source],
  );

  // ONE row per task that FALLS in this week (position = engine order). Those that do not fall here (e.g. the
  // monthly one outside week 1) COLLAPSE: no empty row or repetition (T13).
  const rows = useMemo(
    () =>
      source.items
        .filter((i) => !i.hidden)
        .filter((it) => days.some((d) => d.lines.some((l) => l.item_id === it.id)))
        .sort((a, b) => a.position - b.position),
    [source.items, days],
  );

  const hasAny = source.items.some((i) => !i.hidden);

  // Empty (born so, Block D): the routine of a specific apartment was removed. Empty state that TEACHES and builds
  // the cycle right there (the CTA opens the manager). AFTER all hooks (stable order).
  if (!hasAny && !manage) {
    return (
      <div className="cyc">
        <SourceEmpty title={t("cycle.emptyTitle")} ctaLabel={t("cycle.emptyCta")} onCta={() => setManage(true)} />
        {/* #15: the Routine is ONE engine; "start as" themes it (Home is only the suggested default). One click
           names + colors the source, then you just build the cycle. Seeds nothing. */}
        <CycleFlavors source={source} />
      </div>
    );
  }

  const isCurrent = offset === 0;

  // Groups the week's tasks by CADENCE (fixed order) → colored bands in the matrix.
  const FREQ_ORDER = ["diaria", "semanal", "quinzenal", "mensal", "especifica"] as const;
  const bands = FREQ_ORDER.map((f) => ({
    freq: f as string,
    items: rows.filter((it) => cadenceKeyOf(it, weeks) === f),
  })).filter((band) => band.items.length > 0);

  return (
    <div className="cyc">
      <div className="cyc-toolbar">
        <button
          type="button"
          className="cyc-add-ghost"
          aria-expanded={adding}
          onClick={() => {
            setAdding((v) => !v);
            setManage(false);
          }}
        >
          <span aria-hidden="true">+</span>
          {t("cycle.add")}
        </button>
        <button
          type="button"
          className="cyc-manage-toggle"
          aria-expanded={manage}
          onClick={() => {
            setManage((v) => !v);
            setAdding(false);
          }}
        >
          {t("cycle.manage")}
        </button>
      </div>
      {manage && <CycleManager source={source} weeks={weeks} />}
      {adding && <CycleAddForm source={source} weeks={weeks} onClose={() => setAdding(false)} />}
      {toggle.isError && (
        <p className="cyc-error" role="alert">
          {t("source.changeError", "Não foi possível concluir a alteração. Tente novamente.")}
        </p>
      )}

      {/* editorial header + cycle GEM navigator (current week = home) */}
      <div className="cyc2-head">
        <div className="cyc2-title">
          <h2 className="cyc2-h1" role="heading" aria-level={2}>
            {weekRel(t, offset)}
          </h2>
          <p className="cyc2-sub">
            {fmtDM(wMon)} – {fmtDM(wSun)}
            {isCurrent && (
              <>
                {" "}
                &nbsp;·&nbsp;{" "}
                <span className="cyc2-hoje">
                  {t("cycle.todayIs", {
                    day: new Intl.DateTimeFormat(i18n.language, { weekday: "long" }).format(today),
                  })}
                </span>
              </>
            )}
          </p>
        </div>
        <nav className="cyc2-wknav" aria-label={t("cycle.cyclePos", { n: cyc, total: weeks })}>
          <div className="cyc2-wknav-row">
            <button
              type="button"
              className="cyc2-navb"
              aria-label={t("cycle.prevWeek")}
              disabled={offset <= minOffset}
              onClick={() => setWeekOffset((n) => Math.max(minOffset, n - 1))}
            >
              ‹
            </button>
            <span className="cyc2-wknav-cap">{t("cycle.cyclePos", { n: cyc, total: weeks })}</span>
            <button
              type="button"
              className="cyc2-navb"
              aria-label={t("cycle.nextWeek")}
              disabled={offset >= maxOffset}
              onClick={() => setWeekOffset((n) => Math.min(maxOffset, n + 1))}
            >
              ›
            </button>
          </div>
          {!isCurrent && (
            <button type="button" className="cyc2-voltar" onClick={() => setWeekOffset(0)}>
              <span className="cyc2-voltar-arrow" aria-hidden="true">
                ←
              </span>
              {t("cycle.backToday")}
            </button>
          )}
        </nav>
      </div>

      {/* MATRIX, "Matriz" direction (Phase B): bands by CADENCE (rule in the tone), 1 row per task × 7 days, the
         signal is a CIRCLE in the frequency color: done (filled+✓) / to do (ring, past+today checkable) /
         preview (dot, inert future). Today = highlighted column. */}
      {rows.length > 0 ? (
        <section className="cyc2-card" aria-label={t("cycle.matrixLabel")}>
          <p className="cyc2-scroll-hint">{t("cycle.scrollDays")}</p>
          <div className="cyc2-matrix" tabIndex={0} role="region" aria-label={t("cycle.matrixLabel")}>
            <div className="cyc2-grid">
              <div className="cyc2-row cyc2-mhead">
                <div className="cyc2-corner" aria-hidden="true" />
                {days.map(({ date, dow }) => {
                  const isToday = sameDay(date, today);
                  const wkend = dow === 0 || dow === 6;
                  const wd = t(`calendar.weekdayShort.${dow}`);
                  // minimal label (mobile, 34px cell): charAt(0) alone was ambiguous (S T Q Q S S D). The cell is
                  // much narrower than the tested precedent (.cyc-day-chip needed ~44px to fit "DOM" in the same
                  // font/size; this cyc2-dh has only 34px), so 3 letters do not fit even with a smaller font;
                  // 1st+3rd letter distinguishes the 7 days without needing a new i18n key. The full name goes in
                  // title (it is in aria too).
                  const wdMin = `${wd.charAt(0)}${wd.charAt(2) || wd.charAt(1) || ""}`;
                  const wdFull = new Intl.DateTimeFormat(i18n.language, { weekday: "long" }).format(date);
                  return (
                    <div
                      key={dow}
                      className={`cyc2-dh${isToday ? " is-today" : ""}${wkend ? " is-wkend" : ""}`}
                      role="columnheader"
                      title={wdFull}
                    >
                      <span className="cyc2-dow">
                        <span className="cyc2-dow-full">{wd}</span>
                        <span className="cyc2-dow-min">{wdMin}</span>
                      </span>
                      <span className="cyc2-num">{date.getDate()}</span>
                    </div>
                  );
                })}
              </div>
              {bands.map((band) => (
                <div key={band.freq} className={`cyc2-band cyc2-band-${band.freq}`}>
                  {band.items.map((it) => (
                    <div key={it.id} className="cyc2-row" role="row">
                      <div className="cyc2-name">{it.title}</div>
                      {days.map(({ date, dow, lines }) => {
                        const isToday = sameDay(date, today);
                        const isFuture = date > today;
                        const wkend = dow === 0 || dow === 6;
                        const line = lines.find((l) => l.item_id === it.id);
                        const cls = `cyc2-cell${isToday ? " is-today" : ""}${wkend ? " is-wkend" : ""}`;
                        if (!line) return <span key={dow} className={cls} aria-hidden="true" />;
                        const dayLabel = t(`calendar.weekdayShort.${dow}`);
                        if (isFuture) {
                          return (
                            <span key={dow} className={cls}>
                              <span
                                className="cyc2-dot"
                                role="img"
                                aria-label={t("cycle.cellFuture", { item: it.title, day: dayLabel })}
                              />
                            </span>
                          );
                        }
                        const done = doneKeys?.has(line.source_key) ?? false;
                        const by = done ? markAuthor(line.source_key) : null;
                        const byOther = by && !by.isMe ? by : null;
                        return (
                          <span key={dow} className={cls}>
                            <button
                              type="button"
                              className={`cyc2-mark${isToday ? " is-today" : ""}`}
                              aria-pressed={done}
                              title={byOther?.name}
                              aria-label={
                                t("cycle.cellLabel", { item: it.title, day: dayLabel }) + (by ? ` · ${by.name}` : "")
                              }
                              onClick={() => toggle.mutate({ source_key: line.source_key, done: !done })}
                            >
                              <span className="cyc2-sig" aria-hidden="true" data-by={byOther ? "1" : undefined}>
                                {byOther ? (
                                  <span className="cyc2-by">{byOther.name.trim().charAt(0).toUpperCase()}</span>
                                ) : null}
                              </span>
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
          {/* The legend explains the colors on screen: with a single cadence there is nothing to tell apart. */}
          {bands.length > 1 && (
            <div className="cyc2-legend" aria-label={t("cycle.cadences")}>
              {bands.map(({ freq }) => (
                <span key={freq} className={`cyc2-leg cyc2-leg-${freq}`}>
                  <i aria-hidden="true" />
                  {t(`cycle.freq.${freq}`)}
                </span>
              ))}
            </div>
          )}
          <p className="cyc2-foot">{t("cycle.matrixFoot")}</p>
        </section>
      ) : (
        <p className="cyc-week-free">{t("cycle.weekFree")}</p>
      )}
    </div>
  );
}

// Cycle task manager (edit mode only) + selector of N weeks
function CycleManager({ source, weeks }: { source: SourceWithItems; weeks: number }) {
  const { t } = useTranslation();
  const deleteItem = useDeleteItem(source.id);
  const updateItem = useUpdateItem(source.id);
  const updateSource = useUpdateSource();

  // On entering edit mode (the manager only mounts here), it scrolls into view and focuses the field: edit mode
  // becomes VISIBLE at once (#11 "clicking Editar changed nothing").
  const rootRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      rootRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      labelRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, []);

  const setWeeks = (n: number) => {
    const v = Math.min(WEEK_MAX, Math.max(WEEK_MIN, n));
    if (v === weeks) return;
    updateSource.mutate({ id: source.id, config: { ...source.config, cycle_weeks: v } });
  };

  const sorted = useMemo(
    () =>
      [...source.items]
        .filter((i) => !i.hidden)
        .sort((a, b) => dowRank(a) - dowRank(b) || a.title.localeCompare(b.title)),
    [source.items],
  );

  // Suffix only when weeks were picked by hand. Accepts the legacy number and the new list.
  const explicitWeek = (c: unknown) => {
    const selected = cycleWeeksOf(c, weeks);
    return selected.length === 0 ? "" : ` · ${t("cycle.onWeeks", { weeks: selected.join(" · ") })}`;
  };

  return (
    <div className="cyc-manage" ref={rootRef}>
      <h3 className="cyc-manage-title">{t("cycle.manage")}</h3>

      {/* Selector of N weeks of the cycle (1–6), previously locked at 4 (T13/#27). */}
      <div className="cyc-weeks-sel">
        <span className="cyc-weeks-lbl" id={`cyc-weeks-${source.id}`}>
          {t("cycle.weekCount")}
        </span>
        <div className="cyc-weeks-seg" role="radiogroup" aria-labelledby={`cyc-weeks-${source.id}`}>
          {Array.from({ length: WEEK_MAX - WEEK_MIN + 1 }, (_, i) => i + WEEK_MIN).map((n) => (
            <button
              key={n}
              type="button"
              className="cyc-weeks-opt"
              role="radio"
              aria-checked={n === weeks}
              onClick={() => setWeeks(n)}
            >
              {n}
            </button>
          ))}
        </div>
        <p className="cyc-weeks-hint">{t("cycle.weekCountHint")}</p>
      </div>

      <ul className="cyc-manage-list">
        {sorted.length === 0 && <li className="cyc-manage-empty">{t("cycle.empty")}</li>}
        {sorted.map((it) => (
          <CycleItemRow
            key={it.id}
            item={it}
            weeks={weeks}
            explicitWeek={explicitWeek}
            onSave={async (title, payload) => {
              await updateItem.mutateAsync({ itemId: it.id, title, payload });
            }}
            onDelete={() => deleteItem.mutate(it.id)}
          />
        ))}
      </ul>

      {deleteItem.isError && (
        <p className="cyc-error" role="alert">
          {t("source.changeError", "Não foi possível concluir a alteração. Tente novamente.")}
        </p>
      )}
      <CycleAddForm source={source} weeks={weeks} inputRef={labelRef} />
    </div>
  );
}

/** Creation uses the same fields in the manager and in the primary action above the week. */
function CycleAddForm({
  source,
  weeks,
  inputRef,
  onClose,
}: {
  source: SourceWithItems;
  weeks: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id);
  const [label, setLabel] = useState("");
  // Days: start EMPTY (20-user test: the pre-checked Monday went unnoticed and the task was born "Seg·Sáb" without
  // the person noticing). Empty now explicitly means "every day".
  const [days, setDays] = useState<Set<number>>(() => new Set());
  const [repeat, setRepeat] = useState<RepeatMode>("weekly");
  const [selectedWeeks, setSelectedWeeks] = useState<Set<number>>(() => new Set());

  const needsWeek = repeat === "specific" && selectedWeeks.size === 0;
  const busy = useRef(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const title = label.trim();
    if (!title || needsWeek || busy.current) return;
    busy.current = true;
    try {
      await addItem.mutateAsync({
        title,
        kind: "chore",
        payload: {
          dow: DOWS.filter((d) => days.has(d)),
          freq: freqForRepeat(repeat, days.size === 0),
          cycle: repeat === "specific" ? [...selectedWeeks].sort((a, b) => a - b) : "",
        },
      });
      setLabel("");
      setDays(new Set());
      setRepeat("weekly");
      setSelectedWeeks(new Set());
      onClose?.();
    } catch {
      /* Keep the draft available for retry. */
    } finally {
      busy.current = false;
    }
  };

  return (
    <form className="cyc-add" onSubmit={submit}>
      <fieldset disabled={addItem.isPending}>
        <legend>{t("cycle.add")}</legend>
        <input
          ref={inputRef}
          autoFocus={!inputRef}
          aria-label={t("cycle.fieldLabel")}
          className="cyc-add-label"
          value={label}
          placeholder={t("cycle.fieldLabel")}
          onChange={(e) => setLabel(e.target.value)}
        />
        <RepeatControls
          days={days}
          setDays={setDays}
          repeat={repeat}
          setRepeat={setRepeat}
          selectedWeeks={selectedWeeks}
          setSelectedWeeks={setSelectedWeeks}
          weeks={weeks}
          t={t}
        />
        <div className="cyc-add-row">
          <button type="submit" className="cyc-add-btn" disabled={!label.trim() || needsWeek || addItem.isPending}>
            + {t("cycle.add")}
          </button>
          {onClose && (
            <button type="button" className="cyc-mi-cancel" onClick={onClose}>
              {t("common.cancel")}
            </button>
          )}
        </div>
        {addItem.isError && (
          <p className="cyc-error" role="alert">
            {t("first.saveError")}
          </p>
        )}
      </fieldset>
    </form>
  );
}

// A cycle task, editable inline (T5): renames + changes day/frequency/week REUSING the same fields as the add form,
// never "delete and redo". The backend already accepts it (PATCH payload).
function CycleItemRow({
  item,
  weeks,
  explicitWeek,
  onSave,
  onDelete,
}: {
  item: SourceItem;
  weeks: number;
  explicitWeek: (c: unknown) => string;
  onSave: (title: string, payload: Record<string, unknown>) => Promise<void>;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const [label, setLabel] = useState(item.title);
  const [days, setDays] = useState<Set<number>>(() => new Set(dowsOf(item)));
  const [repeat, setRepeat] = useState<RepeatMode>(() => repeatModeOf(item, weeks));
  const [selectedWeeks, setSelectedWeeks] = useState<Set<number>>(
    () => new Set(cycleWeeksOf(item.payload.cycle, weeks)),
  );

  const start = () => {
    setLabel(item.title);
    setDays(new Set(dowsOf(item)));
    setRepeat(repeatModeOf(item, weeks));
    setSelectedWeeks(new Set(cycleWeeksOf(item.payload.cycle, weeks)));
    setFailed(false);
    setEditing(true);
  };
  const save = async () => {
    const title = label.trim();
    if (!title || busy.current || (repeat === "specific" && selectedWeeks.size === 0)) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    try {
      await onSave(title, {
        ...item.payload,
        dow: DOWS.filter((d) => days.has(d)),
        freq: freqForRepeat(repeat, days.size === 0),
        cycle: repeat === "specific" ? [...selectedWeeks].sort((a, b) => a - b) : "",
      });
      setEditing(false);
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  if (editing) {
    return (
      <li className="cyc-manage-item cyc-mi-editing">
        <fieldset disabled={pending}>
          <legend>{t("cycle.editTask")}</legend>
          <input
            autoFocus
            aria-label={t("cycle.fieldLabel")}
            className="cyc-add-label"
            value={label}
            placeholder={t("cycle.fieldLabel")}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") setEditing(false);
            }}
          />
          <RepeatControls
            days={days}
            setDays={setDays}
            repeat={repeat}
            setRepeat={setRepeat}
            selectedWeeks={selectedWeeks}
            setSelectedWeeks={setSelectedWeeks}
            weeks={weeks}
            t={t}
          />
          <div className="cyc-add-row">
            <button
              type="button"
              className="cyc-add-btn"
              disabled={!label.trim() || (repeat === "specific" && selectedWeeks.size === 0)}
              onClick={save}
            >
              {t("common.save")}
            </button>
            <button type="button" className="cyc-mi-cancel" onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </button>
          </div>
          {failed && (
            <p className="cyc-error" role="alert">
              {t("first.saveError")}
            </p>
          )}
        </fieldset>
      </li>
    );
  }

  return (
    <li className="cyc-manage-item">
      <span className="cyc-mi-dot" data-freq={cadenceKeyOf(item, weeks)} aria-hidden="true" />
      <button type="button" className="cyc-mi-title cyc-mi-titlebtn" title={t("cycle.editTask")} onClick={start}>
        {item.title}
      </button>
      <span className="cyc-mi-meta">
        {/* "Diária" has no fixed day (appears on all 7): do not show a misleading weekday. */}
        {`${daysLabel(t, item)} · ${t(`cycle.freq.${cadenceKeyOf(item, weeks)}`)}`}
        {explicitWeek(item.payload.cycle)}
      </span>
      <button
        type="button"
        className="cyc-mi-edit"
        aria-label={t("cycle.editTask")}
        title={t("cycle.editTask")}
        onClick={start}
      >
        <PenGlyph size={16} />
      </button>
      <ConfirmDelete triggerClassName="cyc-mi-del" label={t("cycle.delete")} onConfirm={onDelete} />
    </li>
  );
}

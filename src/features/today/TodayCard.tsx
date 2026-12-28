import "@/components/DoneItem.css";
// src/features/today/TodayCard.tsx: the Today cards.
//  RhythmHero → the heart: one card per PERIOD (morning/afternoon/evening), each with its own TONE, without time,
//  with "+ add" per period (ARCHITECTURE §6).
//  SourceCard → "rest of the day": the other sources, flat list with a check in the source color.
// The crossable state is by attribute (.eut-item[data-done]); "done" comes from the server keys.

import { displaySourceTitle } from "@/lib/sourceTitle";
import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import todayStyles from "./today.module.css";
import type { SourceItem } from "@shared/types";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { MOMENTS, type Moment, type TodayLine } from "@shared/engines";
import { workoutForDate, workoutMode, sessionEntries, sourceModality } from "@shared/workout";
import { shoppingLineTotal, shoppingTotal } from "@shared/shopping";
import { revOf, SPACED_OFFSETS } from "@shared/planner";
import { formatMoney } from "@/lib/money";
import { formatClockRange } from "@/lib/temporal";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useAuth } from "@/lib/auth";
import { isoDate } from "@shared/occurrence";
import { useConcludeSession } from "@/features/workout/useConcludeSession";
import { timetableForDate } from "@shared/plannerConfig";
import { sourceKey } from "@shared/keys";
import type { SourceWithItems } from "@/lib/sources";
import { useAddItem, useSetSourceToday, useUpdateItem } from "@/lib/sources";
import { useToday } from "@/lib/useToday";
import { isoDay } from "@/lib/dates";
import { useCalendarAgenda } from "@/lib/agenda";
import { useDoneKeys } from "@/lib/completion";
import { useTodayCollapsed } from "@/lib/todayCollapsed";
import { useTodayPins } from "@/lib/todayPins";
import { DoneItem } from "@/components/DoneItem";
import { SwipeRow } from "@/components/SwipeRow";
import { QuickAdd } from "@/components/QuickAdd";
import { SourceIcon } from "@/components/SourceIcon";
import { PeopleGlyph } from "@/components/PeopleGlyph";
import "@/features/source/share.css";

interface SharedProps {
  isDone: (key: string) => boolean;
  onToggle: (key: string, next: boolean) => void;
}

/**
 * Source card header: line icon + title in natural case. The rule below already carries the source COLOR; repeating
 * a colored dot left the header with the generic grammar dot + icon + small caps.
 */
/** The collapse gesture, when it exists. See src/lib/todayCollapsed.ts for why "never by itself". */
interface Fold {
  collapsed: boolean;
  onToggle: () => void;
}

function CardHead({
  source,
  color,
  fold,
  fixed,
  title,
}: {
  source: SourceWithItems;
  color: string;
  fold?: Fold;
  fixed?: boolean;
  title?: string;
}) {
  const { t } = useTranslation();
  const pins = useTodayPins();
  const pinned = pins.isPinned(source.id);
  const setToday = useSetSourceToday();
  return (
    <>
      <div className="eut-source-head">
        <span className="eut-source-icon" style={{ color }} aria-hidden="true">
          <SourceIcon type={source.type} size={16} />
        </span>
        <span className="eut-source-title" role="heading" aria-level={3}>
          {title || displaySourceTitle(source, t)}
        </span>
        {source.shared_role && (
          <span className="eut-shared-mark" title={t("share.sharedMark")} role="img" aria-label={t("share.sharedMark")}>
            <PeopleGlyph size={12} />
          </span>
        )}
        {/* Card outside the grid (Loose items): dragging and pinning would have no effect. */}
        {!fixed && (
          <span className="eut-card-order-controls">
            <button
              type="button"
              className="eut-card-drag"
              data-drag-handle
              aria-label={t("today.reorderCard", { name: displaySourceTitle(source, t) })}
              title={t("today.reorderCard", { name: displaySourceTitle(source, t) })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="5" cy="4" r="1" />
                <circle cx="11" cy="4" r="1" />
                <circle cx="5" cy="8" r="1" />
                <circle cx="11" cy="8" r="1" />
                <circle cx="5" cy="12" r="1" />
                <circle cx="11" cy="12" r="1" />
              </svg>
            </button>
            <button
              type="button"
              className="eut-card-pin"
              data-active={pinned ? "1" : "0"}
              aria-pressed={pinned}
              aria-label={t(pinned ? "source.pinOnHint" : "source.pinOffHint")}
              title={t(pinned ? "source.pinOnHint" : "source.pinOffHint")}
              onClick={() => pins.toggle(source.id)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 2.5h6l-1 4 2 2v1H4v-1l2-2zM8 9.5v4" />
              </svg>
            </button>
            {/* Leaves Today (per person) and goes to "Hidden", at the end of Today, from where it comes back. */}
            <button
              type="button"
              className="eut-card-pin eut-card-hide"
              aria-label={t("today.hideCard", { name: displaySourceTitle(source, t) })}
              title={t("today.hideCard", { name: displaySourceTitle(source, t) })}
              disabled={setToday.isPending}
              onClick={() => setToday.mutate({ id: source.id, show: false })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z" />
                <circle cx="8" cy="8" r="1.6" />
                <path d="M3 13 13 3" />
              </svg>
            </button>
          </span>
        )}
        {/* Only appears with the whole card done, and only because the person clicks. Text (not icon-only)
           because the gesture is rare and needs to explain itself; visible on touch, never only on hover. */}
        {fold && (
          <button type="button" className="eut-card-fold" aria-expanded={!fold.collapsed} onClick={fold.onToggle}>
            {fold.collapsed ? t("today.unfold") : t("today.fold")}
          </button>
        )}
      </div>
      {/* STAGE 4: the rule becomes the panel's top border (today.module.css handles position/height); only the
         real source color goes in here, without the diluted mix that served the old rule. */}
      <span className="eut-source-divider" style={{ "--cat-color": color } as CSSProperties} />
    </>
  );
}

/**
 * Collapsing ONE card: only offered with everything done, and the stored state only holds while it stays that way.
 * If something becomes open again (unchecked, a new row came in), the card reopens by itself: collapsed never hides
 * work that is still waiting. See src/lib/todayCollapsed.ts.
 */
function useFold(sourceId: string, allDone: boolean): { collapsed: boolean; fold?: Fold } {
  const { isCollapsed, toggle } = useTodayCollapsed();
  const onToggle = useCallback(() => toggle(sourceId), [toggle, sourceId]);
  if (!allDone) return { collapsed: false };
  return { collapsed: isCollapsed(sourceId), fold: { collapsed: isCollapsed(sourceId), onToggle } };
}

/** Period → tone (DESIGN_HOOKS / Today reference): morning=tranquilo, afternoon=foco, evening=leve. */
const TONE_BY_MOMENT: Record<Moment, string> = {
  manha: "tranquilo",
  tarde: "foco",
  noite: "leve",
};

/** Source color: the user's (--cat-color) or a fallback from the suggested palette by position. */
export function sourceColor(source: SourceWithItems): string {
  return source.color || `var(--cat-${(source.position % 7) + 1})`;
}

// PERMANENT SEAT (D4): evolution of refinement 1a. The intention remains: a source with nothing today does NOT
// disappear (disappearing taught "this source does not exist", the partial day bug). But the SEAT stopped being a
// hollow card: it became a ROW in the "Free today" section (see LivreHoje/FreeRow above), calm and clickable.
// FREE_KEY gives the short status per type (only where it says something; list/cycle/planner show only the name).
const FREE_KEY: Partial<Record<SourceWithItems["type"], string>> = {
  tasks: "today.free.tasks",
  calendar: "today.free.calendar",
  reading_list: "today.free.reading",
  workout: "today.free.workout",
  shopping: "today.free.shopping",
  timetable: "today.free.timetable",
};

// FREE TODAY (refinement 1a · hybrid, unanimous decision of the 6 personas). A source with nothing today does NOT
// become a hollow card: it becomes a calm ROW (color dot + name + short status when it says something), grouped in
// a single section. The WHOLE ROW is the door (opens the source) with a visible ↗, never hover-only, so the person
// can open from there without digging through Areas (owner's fear + guardrail: the action does not disappear on
// touch).
export function LivreHoje({ sources, agendaDoor }: { sources: SourceWithItems[]; agendaDoor?: boolean }) {
  const { t } = useTranslation();
  if (sources.length === 0 && !agendaDoor) return null;
  return (
    <section className="eut-livre">
      <div className="eut-livre-head">
        <span className="eut-livre-eyebrow" role="heading" aria-level={2}>
          {t("today.livreHoje")}
        </span>
        <span className="eut-livre-rule" />
      </div>
      <div className="eut-livre-rows">
        {[...sources]
          .sort((a, b) => a.position - b.position)
          .map((s) => (
            <FreeRow key={s.id} source={s} />
          ))}
        {/* General test 2026-07: the Calendar must appear FROM THE START: before, the calendar source was only
           born on opening the tab, and Today had no door. Without a source yet, this row leads to the tab (which
           creates the singleton on the 1st visit). */}
        {agendaDoor && (
          <Link to="/calendar" className="eut-free-row">
            <span className="eut-free-dot" style={{ background: "var(--accent)" }} aria-hidden="true" />
            <span className="eut-free-name">{t("calendar.defaultTitle")}</span>
            <span className="eut-free-status">· {t("today.free.calendar")}</span>
            <span className="eut-free-go" aria-hidden="true">
              ↗
            </span>
          </Link>
        )}
      </div>
    </section>
  );
}

function FreeRow({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const color = sourceColor(source);
  const statusKey = FREE_KEY[source.type]; // undefined for list/cycle/planner → only the name (the header already says "free")
  const inner = (
    <>
      <span className="eut-free-dot" style={{ background: color }} aria-hidden="true" />
      <span className="eut-free-name">
        {source.type === "reading_list" ? t("reading.title") : displaySourceTitle(source, t)}
      </span>
      {statusKey && <span className="eut-free-status">· {t(statusKey)}</span>}
      <span className="eut-free-go" aria-hidden="true">
        ↗
      </span>
    </>
  );
  if (source.type === "reading_list")
    return (
      <Link to="/reading" className="eut-free-row">
        {inner}
      </Link>
    );
  return source.type === "calendar" ? (
    <Link to="/calendar" className="eut-free-row">
      {inner}
    </Link>
  ) : (
    <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-free-row">
      {inner}
    </Link>
  );
}

// RHYTHM (hero)
export function RhythmHero({
  source,
  lines,
  isDone,
  onToggle,
  nowMoment,
}: SharedProps & { source: SourceWithItems; lines: TodayLine[]; nowMoment?: Moment | null }) {
  const { t } = useTranslation();
  const noPeriod = lines.filter((l) => !l.moment);

  // No quick-add on the cards: adding here would write weekly CONFIGURATION without the person noticing (product
  // decision 2026-07-02). Structuring the rhythm is on its own page → link below. A moment that has ALREADY PASSED
  // recedes slightly (never reorders, never red: the day flows).
  return (
    <div className="eut-rhythm-block">
      {/* block header: identity + the door to structure, on the same line, rule below (2026-09-01 rework: the
         door lived loose in the footer; now it closes the header, like the rest of the page's sections). */}
      <div className="eut-rhythm-id">
        <span className="eut-rhythm-id-icon" style={{ color: sourceColor(source) }} aria-hidden="true">
          <SourceIcon type="rhythm" size={13} />
        </span>
        <span className="eut-rhythm-id-name" role="heading" aria-level={2}>
          {displaySourceTitle(source, t)}
        </span>
        <Link
          to="/source/$sourceId"
          params={{ sourceId: source.id }}
          className="eut-rhythm-open-link"
          aria-label={t("today.openRhythm")}
        >
          {t("today.openRhythm")} <span aria-hidden="true">→</span>
        </Link>
      </div>
      <div className="eut-rhythm-grid">
        {MOMENTS.map((m) => {
          const tone = TONE_BY_MOMENT[m];
          const items = lines.filter((l) => l.moment === m);
          const isNow = m === nowMoment;
          const isPast = nowMoment != null && MOMENTS.indexOf(m) < MOMENTS.indexOf(nowMoment);
          // a complete moment "settles": a quiet ✓ on the label: information, never fanfare
          const settled = items.length > 0 && items.every((l) => isDone(l.source_key));
          return (
            <article
              key={m}
              className="eut-rhythm-card"
              data-current={isNow ? "1" : "0"}
              data-past={isPast ? "1" : "0"}
              style={{ "--now-tone": `var(--tone-${tone})` } as CSSProperties}
            >
              <div className="eut-rhythm-head">
                <span
                  className="eut-rhythm-period"
                  role="heading"
                  aria-level={3}
                  style={{ "--pcol": `var(--tone-${tone})` } as CSSProperties}
                >
                  {t(`today.period.${m}`)}
                </span>
                {settled && (
                  <span className="eut-rhythm-settled" aria-hidden="true" style={{ color: `var(--tone-${tone})` }}>
                    ✓
                  </span>
                )}
                {isNow && <span className="eut-rhythm-now">· {t("today.nowTag")}</span>}
              </div>
              {items.length === 0 ? (
                // Period with nothing today: the frame had the label floating and nothing else, the most visible
                // element on the screen with the worst finish, precisely on partial days, which are the common
                // case. A quiet line closes the card without demanding anything.
                <p className="eut-rhythm-empty">{t("today.rhythmEmptyPeriod")}</p>
              ) : (
                items.map((line) => (
                  <RhythmItem
                    key={line.source_key}
                    line={line}
                    tone={tone}
                    done={isDone(line.source_key)}
                    onToggle={() => onToggle(line.source_key, !isDone(line.source_key))}
                  />
                ))
              )}
            </article>
          );
        })}

        {noPeriod.length > 0 ? (
          // 4th frame closes the chord of the day (v4 R1): --tone-livre, never again the "turned off" look. Copy
          // stays "No period" until it is decided whether to use "All day".
          <article className="eut-rhythm-card">
            <div className="eut-rhythm-head">
              <span
                className="eut-rhythm-period"
                role="heading"
                aria-level={3}
                style={{ "--pcol": "var(--tone-livre)" } as CSSProperties}
              >
                {t("today.period.none")}
              </span>
            </div>
            {noPeriod.map((line) => (
              <RhythmItem
                key={line.source_key}
                line={line}
                tone="livre"
                done={isDone(line.source_key)}
                onToggle={() => onToggle(line.source_key, !isDone(line.source_key))}
              />
            ))}
          </article>
        ) : null}
      </div>
    </div>
  );
}

export function RhythmItem({
  line,
  tone,
  done,
  onToggle,
}: {
  line: TodayLine;
  tone: string | null; // null = no period (neutral color)
  done: boolean;
  onToggle: () => void;
}) {
  const accent = tone ? `var(--tone-${tone})` : "var(--accent)";
  // PR1 (handoff refinement): the rhythm item becomes a single ROW: name + time on the same baseline, check on the
  // right. The per-item rule left (the tone already lives in the period card's border/background).
  return (
    <label className="eut-rhythm-item eut-item" data-done={done ? "1" : "0"}>
      <input type="checkbox" className="eut-check-input" checked={done} onChange={onToggle} />
      <span className="eut-rhythm-task">
        {line.title}
        {line.time ? <span className="eut-rhythm-time">{line.time}</span> : null}
      </span>
      <span className="eut-check eut-check--lg" aria-hidden="true" style={{ color: accent }}>
        <span className="eut-mark">✓</span>
      </span>
    </label>
  );
}

// SOURCE (rest of the day)
export function SourceCard({
  source,
  lines,
  isDone,
  onToggle,
  onFree,
}: SharedProps & { source: SourceWithItems; lines: TodayLine[]; onFree?: (id: string, free: boolean) => void }) {
  // Studies (planner) has its own card: today's classes and items, with the review whisper (subject · d+N).
  // Delegates BEFORE any hook of this card.
  if (source.type === "planner") {
    return <StudyTodayCard source={source} lines={lines} isDone={isDone} onToggle={onToggle} onFree={onFree} />;
  }
  const { t, i18n } = useTranslation();
  const add = useAddItem(source.id);
  const color = sourceColor(source);
  const today = useToday();
  const timetableToday = timetableForDate(source.config, today);
  const temporal = useAccountTemporal();
  // Quick-add only where a "loose" item actually APPEARS: list (daily reset) and rhythm (falls into "no period").
  // In cycle/planner, an item without dow/date appears NOWHERE (data black hole) → the card leads to the source
  // page, where creation asks for the right fields.
  const canQuickAdd = source.type === "list" || source.type === "rhythm";
  // Loose items of the day: the card stays in Today even when empty, and each item applies only to today.
  const scratch = source.type === "list" && source.config.daily_scratch === true;

  // Free today (D4 preserved: the source does NOT disappear, it migrates to the "Free today" list): reports and
  // leaves here.
  const nothingToday = !scratch && lines.length === 0 && timetableToday.length === 0;
  useEffect(() => {
    onFree?.(source.id, nothingToday);
  }, [nothingToday, source.id, onFree]);
  const { collapsed, fold } = useFold(
    source.id,
    timetableToday.length === 0 && lines.length > 0 && lines.every((l) => isDone(l.source_key)),
  );
  if (nothingToday) return null;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} fixed={scratch} />
      {!collapsed && timetableToday.length > 0 && (
        <ul className="eut-study-classes">
          {timetableToday.map((slot) => (
            <li key={slot.id} className="eut-study-class" style={{ "--d": color } as CSSProperties}>
              <span className="eut-study-class-time">
                {formatClockRange(slot.start, slot.end, i18n.language, temporal)}
              </span>
              <span className="eut-study-class-body">
                <span className="eut-study-class-name">{slot.label}</span>
                {slot.detail && <span className="eut-study-class-room">{slot.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!collapsed &&
        lines.map((line) => (
          <SwipeRow
            key={line.source_key}
            right={{
              label: t(isDone(line.source_key) ? "today.swipeUndo" : "today.swipeDone"),
              onTrigger: () => onToggle(line.source_key, !isDone(line.source_key)),
            }}
          >
            <DoneItem
              title={line.title}
              done={isDone(line.source_key)}
              onToggle={() => onToggle(line.source_key, !isDone(line.source_key))}
              color={color}
            />
          </SwipeRow>
        ))}
      {!collapsed &&
        (canQuickAdd ? (
          <QuickAdd
            placeholder={t(scratch ? "today.scratch.add" : "today.addTask")}
            pending={add.isPending}
            onAdd={(title) =>
              add.mutateAsync({ title, kind: "task", ...(scratch ? { payload: { day: isoDate(today) } } : {}) })
            }
          />
        ) : (
          <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
            {t("today.open")}
          </Link>
        ))}
    </article>
  );
}

// STUDIES (planner): TODAY's classes and items, only from the current term. A review carries a calm whisper:
// subject · d+N (FE3). What has passed stays in "Left behind", only once, and older reviews in "To pick back up",
// on the page. Key by (date, item), the SAME as the Studies page, so checking here or there hits the same row
// (CONTRACTS §1–2).
interface PlannerDiscipline {
  key: string;
  label: string;
  color: string;
}

export function StudyTodayCard({
  source,
  lines,
  isDone,
  onToggle,
  onFree,
}: SharedProps & { source: SourceWithItems; lines: TodayLine[]; onFree?: (id: string, free: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const color = sourceColor(source);
  const today = useToday();

  const disciplines: PlannerDiscipline[] = Array.isArray(source.config.disciplines)
    ? (source.config.disciplines as PlannerDiscipline[])
    : [];
  const discLabel = (k: unknown): string => disciplines.find((d) => d.key === k)?.label ?? "";
  const itemById = new Map(source.items.map((it) => [it.id, it]));

  // WEEK TIMETABLE: today's classes, at the top of the card. They are INFORMATION, not a checkable item: a class is
  // not "completed", and a check per class would become attendance control, a scoreboard. So they have no
  // completion key and do not enter `lines`.
  const classesToday = timetableForDate(source.config, today);

  // free today (nothing today AND no class): reports and migrates to the "Free today" list.
  const nothingToday = lines.length === 0 && classesToday.length === 0;
  useEffect(() => {
    onFree?.(source.id, nothingToday);
  }, [nothingToday, source.id, onFree]);
  if (nothingToday) return null;

  return (
    <article className="eut-source-card eut-study-card">
      <CardHead source={source} color={color} />
      {classesToday.length > 0 && (
        <ul className="eut-study-classes">
          {classesToday.map((c) => {
            const discipline = disciplines.find((d) => d.key === c.discipline);
            return (
              <li key={c.id} className="eut-study-class" style={{ "--d": discipline?.color ?? color } as CSSProperties}>
                <span className="eut-study-class-time">
                  {formatClockRange(c.start, c.end, i18n.language, temporal)}
                </span>
                <span className="eut-study-class-body">
                  <span className="eut-study-class-name">
                    {discipline?.label || c.label || t("source.planner.classesLabel")}
                  </span>
                  {c.detail && <span className="eut-study-class-room">{c.detail}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {lines.map((line) => {
        const key = line.source_key;
        const done = isDone(key);
        const it = itemById.get(line.item_id);
        const rev = it ? revOf(it) : null;
        // FE3: the review carries the metacognitive context (subject · d+N). A common item of today: title only.
        let whisper = "";
        if (it && rev) {
          const bits: string[] = [];
          const disc = discLabel(it.payload.discipline);
          if (disc) bits.push(disc);
          const offset = SPACED_OFFSETS[rev.i];
          if (offset) bits.push(t("source.planner.reviewOffset", { count: offset }));
          whisper = bits.join(" · ");
        }
        return (
          <label key={line.item_id} className="eut-study-line eut-item" data-done={done ? "1" : "0"}>
            <input type="checkbox" className="eut-check-input" checked={done} onChange={() => onToggle(key, !done)} />
            <span className="eut-check" aria-hidden="true" style={{ color }}>
              <span className="eut-mark">✓</span>
            </span>
            <span className="eut-study-body">
              <span className="eut-study-name">{line.title}</span>
              {whisper && <span className="eut-study-whisper">{whisper}</span>}
            </span>
          </label>
        );
      })}
      <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
        {t("today.open")}
      </Link>
    </article>
  );
}

// TASKS (board): today's open ones, calm, with a shortcut to the board. A done one does NOT evaporate on touch: it
// stays crossed out until it leaves the screen (we only hide those that were ALREADY done when the screen opened).
// The "→" leads to the board, where the editor lives.
const TASKS_TODAY_CAP = 6;

/** Groups the rows by the board section, in the order they appear. A single section: no header. */
/**
 * The board tabs that have something in today's rows, in the order they appear. Today uses this to give each tab a
 * card when there is more than one (TodayPage).
 */
export function taskSectionsToday(
  source: SourceWithItems,
  lines: TodayLine[],
): { id: string; label: string; lines: TodayLine[] }[] {
  return groupBySection(lines, source, new Map(source.items.map((item) => [item.id, item])));
}

function groupBySection(lines: TodayLine[], source: SourceWithItems, itemById: Map<string, SourceItem>) {
  const labels = new Map(
    (Array.isArray(source.config.sections) ? source.config.sections : [])
      .filter(
        (entry): entry is { id: string; label: string } =>
          !!entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string",
      )
      .map((entry) => [entry.id, typeof entry.label === "string" ? entry.label : ""]),
  );
  const groups: { id: string; label: string; lines: TodayLine[] }[] = [];
  for (const line of lines) {
    const id = String(itemById.get(line.item_id)?.payload.section ?? "");
    let group = groups.find((entry) => entry.id === id);
    if (!group) {
      group = { id, label: labels.get(id) ?? "", lines: [] };
      groups.push(group);
    }
    group.lines.push(line);
  }
  if (groups.length < 2) return groups.map((group) => ({ ...group, label: "" }));
  return groups;
}

export function TasksTodayCard({
  source,
  lines,
  ready,
  isPrimary,
  section,
  isDone,
  onToggle,
  onFree,
}: SharedProps & {
  source: SourceWithItems;
  lines: TodayLine[];
  ready: boolean;
  /**
   * Is this card the board the /tasks tab opens? Today (TodayPage) decides, since it sees the active routine. False
   * = shared board or from another routine: the link goes to the source.
   */
  isPrimary: boolean;
  /** Card of ONE board tab: the title is the tab name and the fold is its own. */
  section?: { id: string; label: string };
  onFree?: (id: string, free: boolean) => void;
}) {
  const { t } = useTranslation();
  const color = sourceColor(source);
  const cardId = section ? `${source.id}:${section.id}` : source.id;
  const addItem = useAddItem(source.id);
  const updateItem = useUpdateItem(source.id);
  // Swipe left sends the task to the board trash (restorable in Tasks). In its place stays an "Undo" until the card
  // remounts.
  const [trashed, setTrashed] = useState<{ itemId: string; title: string; payload: Record<string, unknown> } | null>(
    null,
  );

  // A completed one disappears from Today. Only the one the person has just checked HERE stays in place, crossed
  // out, and only until the day rolls over. Before, it was a snapshot of completed ones at mount: with the app open
  // from one day to the next (or with the local replica arriving after the snapshot) the crossed-out ones stayed
  // there forever.
  const day = isoDay(useToday());
  const justDone = useRef<{ day: string; keys: Set<string> }>({ day, keys: new Set() });
  if (justDone.current.day !== day) justDone.current = { day, keys: new Set() };
  const kept = justDone.current.keys;
  const toggleHere = (key: string, next: boolean) => {
    if (next) kept.add(key);
    else kept.delete(key);
    onToggle(key, next);
  };

  // The order comes READY from the engine (shared/engines, `tasks` case): tasks dated today or earlier first, then
  // the undated ones in board order. Replaced the sort by "urgente" (T2, 2026-07-18), which was the tone, a
  // descriptive word, acting as priority: what decides the front of the queue is a FACT (the day the person
  // marked), not a mood. Choice of what enters Today: with any pinned task, only the pinned and the dated ones
  // stay.
  const itemById = new Map(source.items.map((item) => [item.id, item]));
  const anyPinned = source.items.some(
    (item) => item.payload.today === true && (item.payload.state ?? "active") === "active",
  );
  const chosen = anyPinned
    ? lines.filter((l) => {
        const p = itemById.get(l.item_id)?.payload;
        return p?.today === true || typeof p?.date === "string";
      })
    : lines;
  const visible = chosen.filter((l) => !isDone(l.source_key) || kept.has(l.source_key));
  const open = visible.filter((l) => !isDone(l.source_key));
  // Free today (nothing open): reports when the data has loaded and migrates to the "Free today" list.
  useEffect(() => {
    if (ready) onFree?.(cardId, visible.length === 0);
  }, [ready, visible.length, cardId, onFree]);
  const { collapsed, fold } = useFold(cardId, visible.length > 0 && open.length === 0);
  if (visible.length === 0 && !trashed) return null;

  // the cap applies to the OPEN ones; the just-crossed one stays in place
  let openShown = 0;
  const shown = visible.filter((l) => {
    if (isDone(l.source_key)) return true;
    openShown += 1;
    return openShown <= TASKS_TODAY_CAP;
  });
  const extra = open.length - Math.min(open.length, TASKS_TODAY_CAP);

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} title={section?.label} />
      {!collapsed &&
        groupBySection(shown, source, itemById).map((group) => (
          <Fragment key={group.id}>
            {group.label && <p className={todayStyles.taskSection}>{group.label}</p>}
            {group.lines.map((line) => (
              <SwipeRow
                key={line.source_key}
                right={{
                  label: t(isDone(line.source_key) ? "today.swipeUndo" : "today.swipeDone"),
                  onTrigger: () => toggleHere(line.source_key, !isDone(line.source_key)),
                }}
                left={{
                  label: t("today.swipeTrash"),
                  tone: "trash",
                  onTrigger: () => {
                    const item = itemById.get(line.item_id);
                    if (!item) return;
                    setTrashed({ itemId: item.id, title: line.title, payload: item.payload });
                    updateItem.mutate({ itemId: item.id, payload: { ...item.payload, state: "trashed" } });
                  },
                }}
              >
                {itemById.get(line.item_id)?.payload.today === true ? (
                  <div className={todayStyles.pinnedLine}>
                    <DoneItem
                      title={line.title}
                      done={isDone(line.source_key)}
                      onToggle={() => toggleHere(line.source_key, !isDone(line.source_key))}
                      color={color}
                    />
                    <span className={todayStyles.pinnedMark}>{t("today.pinned")}</span>
                    <button
                      type="button"
                      className={todayStyles.unpin}
                      aria-label={`${t("tasks.todayUnpin")} · ${line.title}`}
                      onClick={() => {
                        const item = itemById.get(line.item_id);
                        if (item) updateItem.mutate({ itemId: item.id, payload: { ...item.payload, today: false } });
                      }}
                    >
                      {t("today.unpin")}
                    </button>
                  </div>
                ) : (
                  <DoneItem
                    title={line.title}
                    done={isDone(line.source_key)}
                    onToggle={() => toggleHere(line.source_key, !isDone(line.source_key))}
                    color={color}
                  />
                )}
              </SwipeRow>
            ))}
          </Fragment>
        ))}
      {!collapsed && trashed && (
        <p className={todayStyles.trashed} role="status">
          <span>{t("today.swipeTrashed")}</span>
          <button
            type="button"
            onClick={() => {
              updateItem.mutate({ itemId: trashed.itemId, payload: trashed.payload });
              setTrashed(null);
            }}
          >
            {t("today.swipeUndo")}
          </button>
        </p>
      )}
      {/* T3 (GTD): capture without friction: the task is born here and lives on the board */}
      {!collapsed && (
        <QuickAdd
          placeholder={t("tasks.titlePlaceholder")}
          pending={addItem.isPending}
          onAdd={(title) => addItem.mutateAsync({ title, kind: "task", payload: { state: "active" } })}
        />
      )}
      {/* the board has its own home (/tasks): the generic route was chrome without the board (GTD, 2026-07-18
         analysis). But /tasks opens ONE board only: the own one, of the active routine. When this card is not
         that one (shared with me, or from another routine), the link must go to the source, otherwise it leads
         to a board without the task the person has just written here. */}
      {!collapsed &&
        (isPrimary ? (
          <Link to="/tasks" className="eut-card-link eut-pill-quiet">
            {extra > 0 ? t("today.tasksMore", { count: extra }) : t("today.toBoard")}
          </Link>
        ) : (
          <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
            {extra > 0 ? t("today.tasksMore", { count: extra }) : t("today.toBoard")}
          </Link>
        ))}
    </article>
  );
}

// GYM / WORKOUTS: the "next" of the rotation (or the fixed workout of the day). Reads all done-keys to derive the
// sequence pointer (shared/workout.ts). In fixed mode, renders null on days without a workout (rest): does not
// clutter Today.
export function WorkoutTodayCard({
  source,
  date,
  onFree,
}: SharedProps & { source: SourceWithItems; date: Date; onFree?: (id: string, free: boolean) => void }) {
  const { t } = useTranslation();
  const color = sourceColor(source);
  const { data: doneKeys } = useDoneKeys("");

  const lines = workoutForDate(source, source.items, doneKeys ?? new Set(), date);
  // Single completion: Today completes through the same path as the workout page (check + executed plan).
  const concludeSession = useConcludeSession(source.id);
  // Free today (rest): reports when the checks have loaded and migrates to the "Free today" list.
  useEffect(() => {
    if (doneKeys) onFree?.(source.id, lines.length === 0);
  }, [doneKeys, lines.length, source.id, onFree]);
  const { collapsed, fold } = useFold(source.id, lines.length > 0 && lines.every((ln) => ln.done));
  if (lines.length === 0) return null;

  // Once completed, the card says today's workout is done, instead of a crossed-out "Next workout" (#90 C4).
  const caption = lines.every((ln) => ln.done)
    ? t("workout.doneToday")
    : workoutMode(source) === "sequence"
      ? t("workout.next")
      : t("workout.todayLabel");
  // N6 (2026-07-18 analysis): a session without a title became just the letter: the fallback is the modality, and
  // the session exercises appear as a whisper (real content inside the card, Today's rule).
  const modalityKey: Record<string, string> = {
    gym: "workout.setup.modalityGym",
    running: "workout.setup.modalityRunning",
    swimming: "workout.setup.modalitySwimming",
    cycling: "workout.setup.modalityCycling",
    team: "workout.setup.modalityTeam",
    other: "workout.setup.modalityOther",
  };
  const modalityName = t(modalityKey[sourceModality(source)] ?? "workout.setup.modalityOther");
  // "Natação" in the card title and again on the row repeated the name: then the row uses the session letter.
  const fallbackFor = (letter: string) =>
    modalityName.trim().toLocaleLowerCase() === source.title.trim().toLocaleLowerCase()
      ? t("workout.sessionFallback", { letter })
      : modalityName;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} />
      {!collapsed && <span className="eut-card-cap">{caption}</span>}
      {!collapsed &&
        lines.map((ln) => {
          const focus = typeof ln.item.payload.focus === "string" ? ln.item.payload.focus : "";
          const entries = sessionEntries(ln.item);
          const exNames = entries.slice(0, 3).map((e) => e.name);
          const exExtra = entries.length - exNames.length;
          return (
            <label key={ln.source_key} className="eut-workout-line eut-item" data-done={ln.done ? "1" : "0"}>
              <input
                type="checkbox"
                className="eut-check-input"
                checked={ln.done}
                onChange={() => concludeSession.conclude(ln.item.id, entries, isoDate(date), !ln.done)}
              />
              <span className="eut-workout-letter" style={{ borderColor: color, color }}>
                {ln.letter}
              </span>
              <span className="eut-workout-body">
                <span className="eut-workout-name">{ln.item.title.trim() || fallbackFor(ln.letter)}</span>
                {focus && <span className="eut-workout-focus">{focus}</span>}
                {exNames.length > 0 && (
                  <span className="eut-workout-ex">
                    {exNames.join(" · ")}
                    {exExtra > 0 ? ` +${exExtra}` : ""}
                  </span>
                )}
              </span>
              <span className="eut-check" aria-hidden="true" style={{ color }}>
                <span className="eut-mark">✓</span>
              </span>
            </label>
          );
        })}
      {!collapsed && (
        <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
          {t("workout.open")}
        </Link>
      )}
    </article>
  );
}

// SHOPPING: mirror of the persistent list: checkable items ("in the cart") + the sum. Identity key (same as the
// source page); checking here is the same check there (CONTRACTS §1–2). Renders null when the list is empty
// (emptied → disappears from Today; does not clutter).
const SHOPPING_TODAY_CAP = 5;

export function ShoppingTodayCard({
  source,
  isDone,
  onToggle,
  onFree,
}: SharedProps & { source: SourceWithItems; onFree?: (id: string, free: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const color = sourceColor(source);

  const items = source.items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);
  // Free today (empty list): reports and migrates to the "Free today" list.
  useEffect(() => {
    onFree?.(source.id, items.length === 0);
  }, [items.length, source.id, onFree]);
  // "everything in the cart" is the done state of this source (identity key, no reset by date)
  const { collapsed, fold } = useFold(
    source.id,
    items.length > 0 && items.every((it) => isDone(sourceKey(source.id, it.id, it.id))),
  );
  if (items.length === 0) return null;

  const money = (v: number) => formatMoney(v, i18n.language, user?.currency);
  const total = shoppingTotal(items);
  const shown = items.slice(0, SHOPPING_TODAY_CAP);
  const extra = items.length - shown.length;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} />
      {!collapsed &&
        shown.map((it) => {
          const key = sourceKey(source.id, it.id, it.id);
          const done = isDone(key);
          return (
            <label key={it.id} className="eut-shop-line eut-item" data-incart={done ? "1" : "0"}>
              <input type="checkbox" className="eut-check-input" checked={done} onChange={() => onToggle(key, !done)} />
              <span className="eut-check" aria-hidden="true" style={{ color }}>
                <span className="eut-mark">✓</span>
              </span>
              <span className="eut-shop-name">{it.title}</span>
              <span className="eut-shop-line-total">{money(shoppingLineTotal(it))}</span>
            </label>
          );
        })}
      {!collapsed && (
        <div className="eut-shop-total-row">
          <span className="eut-shop-total-label">{t("today.shopTotal")}</span>
          <span className="eut-shop-total-value" style={{ color }}>
            {money(total)}
          </span>
        </div>
      )}
      {!collapsed && (
        <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
          {extra > 0 ? t("today.shopMore", { count: extra }) : t("today.open")}
        </Link>
      )}
    </article>
  );
}

// CALENDAR: today's occurrences, expanded on the server, crossable (same §7 key as the Calendar; product decision
// to keep crossing out, 2026-07-02). Renders null if there is no event today (does not clutter Today with an empty
// card).
export function CalendarTodayCard({
  source,
  sources = [source],
  date,
  isDone,
  onToggle,
  onFree,
}: SharedProps & {
  source: SourceWithItems;
  sources?: SourceWithItems[];
  date: Date;
  onFree?: (id: string, free: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const today = isoDate(date);
  const accountZone = useAccountTimeZone();
  const { data: occurrences } = useCalendarAgenda(
    sources.map((calendar) => calendar.id),
    today,
    today,
    accountZone,
  );
  const color = sourceColor(source);
  const colors = new Map(sources.map((calendar) => [calendar.id, sourceColor(calendar)]));
  const calendarNames = new Map(sources.map((calendar) => [calendar.id, calendar.title]));
  const cardSource = sources.length > 1 ? { ...source, title: t("nav.calendar") } : source;

  // reports to Today whether it is free (no appointments): only when the calendar has loaded (no flicker).
  useEffect(() => {
    if (occurrences) onFree?.(source.id, occurrences.length === 0);
  }, [occurrences, source.id, onFree]);

  const { collapsed, fold } = useFold(
    source.id,
    !!occurrences && occurrences.length > 0 && occurrences.every((o) => isDone(o.source_key)),
  );

  // free today: disappears from here and enters the "Free today" list (Today decides from the report above).
  if (!occurrences || occurrences.length === 0) return null;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={cardSource} color={color} fold={fold} />
      {!collapsed &&
        occurrences.map((o) => {
          // start AND end time directly (user feedback: the end only appeared on opening the event)
          const start = o.viewer_start_time ?? o.start_time;
          const end = o.viewer_end_time ?? o.end_time;
          const hhmm = o.all_day || !start ? null : formatClockRange(start, end, i18n.language, temporal);
          const eventTitle = o.event_kind === "birthday" ? t("calendar.birthday.of", { name: o.title }) : o.title;
          const eventWithCalendar =
            sources.length > 1 ? `${eventTitle} · ${calendarNames.get(o.source_id) ?? ""}` : eventTitle;
          const label = hhmm ? `${hhmm} · ${eventWithCalendar}` : eventWithCalendar;
          return (
            <SwipeRow
              key={o.event_id + o.date}
              right={{
                label: t(isDone(o.source_key) ? "today.swipeUndo" : "today.swipeDone"),
                onTrigger: () => onToggle(o.source_key, !isDone(o.source_key)),
              }}
            >
              <DoneItem
                title={label}
                done={isDone(o.source_key)}
                onToggle={() => onToggle(o.source_key, !isDone(o.source_key))}
                color={colors.get(o.source_id) ?? color}
              />
            </SwipeRow>
          );
        })}
      {!collapsed && (
        <Link to="/calendar" className="eut-card-link eut-pill-quiet">
          {t("today.openAgenda")}
        </Link>
      )}
    </article>
  );
}

import { behindCandidates, getItemsForDate, type Moment } from "@shared/engines";
import { isRetiredSource } from "@shared/retiredTools";
import { pausedOn } from "@shared/routinePause";
import { isoDate } from "@shared/occurrence";
import { taskRecurrence } from "@shared/taskRecurrence";
import { parseKey, sourceKey } from "@shared/keys";
import { sessionEntries, setKey, workoutForDate, workoutMode } from "@shared/workout";
import { shoppingPreco, shoppingQtde } from "@shared/shopping";
import type { AgendaOccurrence, Source, SourceItem } from "@shared/types";
import { matchScenario } from "./scenarios";
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefs } from "./nativeNotifyPrefs";
import type { DeviceNotice } from "./nativeNotices";
import { muteKey, muteKeyOfNotice } from "@shared/notificationMutes";

/** Colors are "#RRGGBB" or "#AARRGGBB" (Android order), already resolved from the app theme. */
export type WidgetPalette = {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  onAccent: string;
  border: string;
  divider: string;
  textBright: string;
  bg2: string;
  materialBorder: string;
  controlBorder: string;
  /** --cat-1 … --cat-7: tasks use cat-3, the calendar cat-5, as in the Today cards. */
  cats: string[];
  tones: { tranquilo: string; foco: string; leve: string; livre: string; urgente: string };
};
export type WidgetItem = {
  key: string;
  title: string;
  done: boolean;
  time: string | null;
  moment: Moment | null;
  /** The source item, stable across days (the key changes per occurrence). */
  itemId: string;
  /** Tasks only: the day the person set ('YYYY-MM-DD'), or null for an undated task. */
  date?: string | null;
  /** "HH:MM" to remind at, or null. Rhythm: payload.remind. Tasks: payload.time, on the task's own day. */
  remind?: string | null;
};
export type WidgetEvent = {
  key: string;
  title: string;
  date: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  done: boolean;
  tone: string | null;
  birthday: boolean;
};
export type WidgetWorkoutEntry = {
  id: string;
  name: string;
  sets: number;
  load: number | null;
  unit: string | null;
  reps: string | null;
  restSec: number | null;
  setKeys: string[];
  setsDone: boolean[];
};
/** The workout of the day exactly as Today computes it (workoutForDate: rotation or fixed days). */
export type WidgetWorkout = {
  sourceId: string;
  title: string;
  color: string | null;
  cat: number;
  mode: "fixed" | "sequence";
  date: string;
  /** Last day before `date` with a finished session, for "última vez · quarta". */
  lastDate: string | null;
  sessions: Array<{
    key: string;
    title: string;
    letter: string;
    done: boolean;
    focus: string | null;
    exercises: string[];
    entries: WidgetWorkoutEntry[];
  }>;
};
/** The first shopping list: persistent, "in the cart" keys, prices in the account currency. */
export type WidgetShopping = {
  sourceId: string;
  title: string;
  color: string | null;
  cat: number;
  currency: string;
  items: Array<{ key: string; title: string; qty: number; price: number; done: boolean }>;
};
/** The Agora pool. Drawing and accepting stay in the widget, as on the Now screen (nothing is saved). */
export type WidgetPicker = { title: string; items: Array<{ id: string; title: string }> };

export const WIDGET_LABELS = [
  "today",
  "rhythm",
  "week",
  "progress",
  "next",
  "tasks",
  "events",
  "manha",
  "tarde",
  "noite",
  "none",
  "empty",
  "emptyRhythm",
  "emptyEvents",
  "allDone",
  "open",
  "stale",
  "signedOut",
  "allDay",
  "tomorrow",
  "of",
  "practices",
  "completeDays",
  "noProgress",
  "more",
  "doneTasks",
  "completeDay",
  "inDays",
  "now",
  "newTask",
  "noTasks",
  "freeToday",
  "upcoming",
  "pending",
  "calendar",
  "aSeguir",
  "registeredToday",
  "allRhythmDone",
  "doneButton",
  "ofToday",
  "thisWeek",
  "weekSummary",
  "everyDay",
  "openCount",
  "add",
  "forToday",
  "calendarTitle",
  "nextAt",
  "until",
  "openCalendar",
  "dayFree",
  "practicesToday",
  "practiceNext",
  "tasksOpen",
  "nextLower",
  "streakOne",
  "streakMany",
  "todayCount",
  "streakTitle",
  "streakDay",
  "streakDays",
  "streakSafe",
  "streakRisk",
  "streakStart",
  "streakEvening",
  "streakLate",
  "workout",
  "nextWorkout",
  "lastTime",
  "exerciseOf",
  "setOf",
  "rest",
  "setDone",
  "workoutDone",
  "restDay",
  "shopping",
  "missing",
  "items",
  "emptyList",
  "nowTitle",
  "another",
  "willDo",
  "emptyPool",
  "notifyRhythmPublic",
  "notifySummaryTitle",
  "notifyAwayTitle",
  "notifyAwayBody",
  "practicesOne",
  "practicesMany",
  "tasksOne",
  "tasksMany",
  "behindOne",
  "behindMany",
  "eventsOne",
  "eventsMany",
  "workoutToday",
  "nothingToday",
  "channelRhythm",
  "channelSummary",
  "channelAway",
  "channelTasks",
  "notifyTaskPublic",
  "notifyTaskBody",
  "channelCheckin",
  "periodPrev",
  "periodNext",
  "newEvent",
  "openOne",
  "checkinManhaTitle1",
  "checkinManhaBody1",
  "checkinManhaTitle2",
  "checkinManhaBody2",
  "checkinManhaTitle3",
  "checkinManhaBody3",
  "checkinTardeTitle1",
  "checkinTardeBody1",
  "checkinTardeTitle2",
  "checkinTardeBody2",
  "checkinTardeTitle3",
  "checkinTardeBody3",
  "checkinNoiteTitle1",
  "checkinNoiteBody1",
  "checkinNoiteTitle2",
  "checkinNoiteBody2",
  "checkinNoiteTitle3",
  "checkinNoiteBody3",
  "checkinStreakBody",
  "completeTitle",
  "completeBody",
  "away1Body",
  "away2Title",
  "away3Title",
  "away3Body",
  "away4Title",
  "away4Body",
  "channelNotices",
  "noticePublic",
  "examTomorrow",
  "examToday",
  "riskTitle",
  "riskBody",
] as const;
export type WidgetLabel = (typeof WIDGET_LABELS)[number];

export type WidgetSnapshot = {
  version: 2;
  account: string;
  updatedAt: number;
  /** Day the app considered "today" when building. Native code rolls forward only inside `rhythm.days`. */
  day: string;
  weekStart: number;
  /** BCP-47 tag of the app language, so dates on the widget match the app, not the phone. */
  locale: string;
  /** Narrow weekday names, Sunday first, in the app language. */
  weekdays: string[];
  /** `rhythmLabel`: the face of the period labels, which some themes change (themeCharacter.css). */
  theme: {
    light: WidgetPalette;
    dark: WidgetPalette;
    mode: "light" | "dark" | "system";
    rhythmLabel?: "serif" | "sans";
  };
  labels: Record<WidgetLabel, string>;
  /** `color`: the source color the person chose, or null; then `cat` (1–7) picks --cat-n by position, as TodayCard does. */
  /** `streak`: consecutive complete days from GET /completion/rhythm-streak; null when progress is hidden or unknown. */
  rhythm: null | {
    sourceId: string;
    title: string;
    color: string | null;
    cat: number;
    hideProgress: boolean;
    inToday: boolean;
    streak: { current: number; best: number } | null;
    days: Array<{ date: string; items: WidgetItem[] }>;
  };
  /** `items` is exactly the Today task list; `upcoming` holds dated tasks of the next two weeks. */
  tasks: { date: string; color: string | null; cat: number; items: WidgetItem[]; upcoming: WidgetItem[] };
  /**
   * Practices with "Lembrar às" from the OTHER visible rhythms (the first one is in `rhythm`), each with its
   * `date`, for the next WIDGET_RHYTHM_DAYS days. Reminders only; no widget draws them.
   */
  rhythmReminders?: WidgetItem[];
  /** Dated notices with their text ready (bills, exams): the device only schedules and shows them. */
  notices?: DeviceNotice[];
  events: WidgetEvent[];
  /** Open tasks and study work from past days (the Today "behind" section) that are not already in
   *  `tasks.items`. A count only; the day summary uses it while the snapshot is from that day. */
  behind?: number;
  workout: WidgetWorkout | null;
  shopping: WidgetShopping | null;
  picker: WidgetPicker | null;
  /** What this device may announce (nativeNotifyPrefs.ts). */
  notify: NotifyPrefs;
  /** Account streak (ARCHITECTURE §13) for the evening risk notice: 0 when hidden or unknown;
   *  `accountCredited` = the snapshot's day already counted when it was built. */
  accountStreak?: number;
  accountCredited?: boolean;
  /** For the device to refresh `events` in the background (GET /api/agenda?scope=calendars):
   *  which calendars the widget may show and the date range it holds. Ids and dates only. */
  eventSources?: string[];
  eventRange?: { from: string; to: string };
};

type SourceWithItems = Source & { items: SourceItem[] };

export const WIDGET_RHYTHM_DAYS = 14;
const MAX_RHYTHM_REMINDERS = 80;
const MAX_NOTICES = 40;
export const WIDGET_TASK_DAYS = 14;
const MAX_ITEMS = 60;
const MAX_EVENTS = 200;

const noon = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);

export function widgetWeekStart(date: Date, weekStart: number | null | undefined): Date {
  const start = Number.isInteger(weekStart) && weekStart! >= 0 && weekStart! <= 6 ? weekStart! : 1;
  const day = noon(date);
  return addDays(day, -((day.getDay() - start + 7) % 7));
}

/** The rhythm the widgets show: the first visible one in the active routine, as on Today. */
export function widgetRhythmSource<T extends Source>(sources: T[], scenarioId: string | null): T | null {
  return (
    sources
      .filter((s) => s.type === "rhythm" && !s.hidden && !s.archived_at && matchScenario(s, scenarioId))
      .sort((a, b) => a.position - b.position)[0] ?? null
  );
}

/** The color a source uses in the app (`sourceColor` in sources.ts): the chosen one, else --cat-n by
 *  position. Chosen colors are palette tokens ("var(--cat-2)"), resolved per theme on the device. */
function sourceColor(source: Source): { color: string | null; cat: number } {
  const token = /^var\(--cat-([1-7])\)$/.exec(source.color ?? "");
  if (token) return { color: null, cat: Number(token[1]) };
  return {
    color: source.color && /^#[0-9a-f]{3,8}$/i.test(source.color) ? source.color : null,
    cat: (source.position % 7) + 1,
  };
}

/** Agenda window: the six-week month grid that contains [date], and at least two weeks ahead. */
export function widgetEventRange(date: Date, weekStart: number | null | undefined): { from: string; to: string } {
  const gridStart = widgetWeekStart(new Date(date.getFullYear(), date.getMonth(), 1, 12), weekStart);
  const gridEnd = addDays(gridStart, 41);
  const ahead = addDays(date, 13);
  return { from: isoDate(gridStart), to: isoDate(gridEnd > ahead ? gridEnd : ahead) };
}

/** A read projection for the home-screen widgets. Completion truth stays in `completion.ts`;
 *  the widget only carries the keys and the done state the app already shows. */
export function buildWidgetSnapshot(input: {
  account: string;
  sources: SourceWithItems[];
  doneKeys: ReadonlySet<string>;
  occurrences: AgendaOccurrence[];
  date: Date;
  now: Date;
  weekStart: number | null;
  scenarioId: string | null;
  hideProgress: boolean;
  notify?: NotifyPrefs;
  /** Notices other tools computed (nativeNotices.ts), already filtered by the preferences. */
  notices?: DeviceNotice[];
  /** Items the person chose not to be notified about (`task:<id>`, `bill:<id>`, `study:<id>`, #73). */
  mutes?: ReadonlySet<string>;
  /** ISO-4217 currency of the account (null = BRL, as money.ts). */
  currency?: string | null;
  /** The rhythm streak the app already loaded for this source, if any. */
  streak?: { sourceId: string; current: number; best: number; hidden: boolean } | null;
  /** The account streak (GET /completion/account-streak), if loaded. */
  accountStreak?: { current: number; today: string; todayCredited: boolean; hidden: boolean } | null;
  locale: string;
  theme: WidgetSnapshot["theme"];
  labels: WidgetSnapshot["labels"];
}): WidgetSnapshot {
  const { date, doneKeys } = input;
  const active = input.sources
    // Tools that left in the redesign do not reach widgets or notices (shared/retiredTools.ts).
    .filter((s) => !s.hidden && !s.archived_at && !isRetiredSource(s) && matchScenario(s, input.scenarioId))
    .sort((a, b) => a.position - b.position);
  // "Hide from Today" hides a source from the Today widget, never from the rhythm's own widgets.
  const visible = active.filter((s) => !s.hide_today);
  const item = (line: ReturnType<typeof getItemsForDate>[number]): WidgetItem => ({
    key: line.source_key,
    itemId: line.item_id,
    title: line.title,
    done: doneKeys.has(line.source_key),
    time: line.time ?? null,
    moment: line.moment ?? null,
  });

  const rhythmSource = widgetRhythmSource(input.sources, input.scenarioId);
  const weekStart = widgetWeekStart(date, input.weekStart);
  const rhythm = rhythmSource
    ? {
        sourceId: rhythmSource.id,
        title: rhythmSource.title,
        ...sourceColor(rhythmSource),
        hideProgress: input.hideProgress,
        inToday: !rhythmSource.hide_today,
        streak:
          input.streak && input.streak.sourceId === rhythmSource.id && !input.streak.hidden && !input.hideProgress
            ? { current: input.streak.current, best: input.streak.best }
            : null,
        days: Array.from({ length: WIDGET_RHYTHM_DAYS }, (_, i) => {
          const day = addDays(weekStart, i);
          const remindOf = (itemId: string) => {
            const value = rhythmSource.items.find((it) => it.id === itemId)?.payload.remind;
            return typeof value === "string" && /^\d{2}:\d{2}$/.test(value) ? value : null;
          };
          return {
            date: isoDate(day),
            items: getItemsForDate(rhythmSource, rhythmSource.items, day)
              .slice(0, MAX_ITEMS)
              .map((line) => ({ ...item(line), remind: remindOf(line.item_id) })),
          };
        }),
      }
    : null;

  // Each practice reminds on its own time, whichever rhythm it belongs to.
  const rhythmReminders = active
    .filter((s) => s.type === "rhythm" && s.id !== rhythmSource?.id)
    .flatMap((source) =>
      Array.from({ length: WIDGET_RHYTHM_DAYS }, (_, i) => addDays(date, i)).flatMap((day) =>
        getItemsForDate(source, source.items, day).flatMap((line) => {
          const remind = source.items.find((it) => it.id === line.item_id)?.payload.remind;
          return typeof remind === "string" && /^\d{2}:\d{2}$/.test(remind)
            ? [{ ...item(line), date: isoDate(day), remind }]
            : [];
        }),
      ),
    )
    .slice(0, MAX_RHYTHM_REMINDERS);

  // Exams and assignments (Studies): the day before at 19:00, while unchecked (#73: fixed time, one notice).
  const studyNotices: DeviceNotice[] = (input.notify ?? DEFAULT_NOTIFY_PREFS).study
    ? active
        .filter((s) => s.type === "planner")
        .flatMap((source) =>
          source.items
            .filter((it) => !it.hidden && it.payload.exam === true)
            .flatMap((it) => {
              const day =
                typeof it.payload.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(it.payload.date)
                  ? it.payload.date
                  : null;
              if (
                !day ||
                pausedOn(source, day) ||
                day < isoDate(date) ||
                doneKeys.has(sourceKey(source.id, day, it.id))
              )
                return [];
              const eve = isoDate(addDays(new Date(`${day}T12:00:00`), -1));
              const path = `source/${source.id}`;
              return eve >= isoDate(date)
                ? [
                    {
                      key: `exam-eve:${it.id}:${day}`,
                      date: eve,
                      at: "19:00",
                      title: it.title,
                      body: input.labels.examTomorrow,
                      path,
                    },
                  ]
                : [];
            }),
        )
    : [];
  const notices = [...(input.notices ?? []), ...studyNotices]
    .filter((notice) => {
      const mute = muteKeyOfNotice(notice.key);
      return !mute || !input.mutes?.has(mute);
    })
    .sort((a, b) => (a.date + a.at).localeCompare(b.date + b.at))
    .slice(0, MAX_NOTICES);

  const taskSources = visible.filter((s) => s.type === "tasks");
  const payloadOf = (source: SourceWithItems, itemId: string) => source.items.find((it) => it.id === itemId)?.payload;
  const dateOf = (source: SourceWithItems, itemId: string) => {
    const value = payloadOf(source, itemId)?.date;
    return typeof value === "string" ? value : null;
  };
  // A task with a time reminds on its own day only: an earlier date that is still open stays quiet.
  const remindOn = (source: SourceWithItems, itemId: string, iso: string) => {
    const payload = payloadOf(source, itemId);
    const time =
      typeof payload?.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(payload.time) ? payload.time : null;
    if (input.mutes?.has(muteKey("task", itemId))) return null;
    return time && (taskRecurrence(payload) || dateOf(source, itemId) === iso) ? time : null;
  };
  const seen = new Set<string>();
  const firstIso = isoDate(date);
  const uniqueTasks = taskSources
    .flatMap((s) =>
      getItemsForDate(s, s.items, date).map((line) => ({
        ...item(line),
        date: dateOf(s, line.item_id),
        remind: remindOn(s, line.item_id, firstIso),
      })),
    )
    .filter((t) => !seen.has(t.key) && seen.add(t.key))
    .slice(0, MAX_ITEMS);
  // Future days use the same engine, so recurring tasks get the key of that day's occurrence.
  const upcoming = Array.from({ length: WIDGET_TASK_DAYS }, (_, i) => addDays(date, i + 1))
    .flatMap((day) => {
      const iso = isoDate(day);
      return taskSources.flatMap((s) =>
        getItemsForDate(s, s.items, day)
          // The engine also repeats undated and past-dated tasks every day; only that day's own
          // tasks belong here: dated for it, or a recurring series that falls on it.
          .filter((line) => (taskRecurrence(payloadOf(s, line.item_id)) ? true : dateOf(s, line.item_id) === iso))
          .map((line) => ({ ...item(line), date: iso, remind: remindOn(s, line.item_id, iso) })),
      );
    })
    .filter((t) => !seen.has(t.key) && seen.add(t.key))
    .slice(0, MAX_ITEMS);

  const taskKeys = new Set(uniqueTasks.map((t) => t.key));
  const behind = visible
    .flatMap((s) => behindCandidates(s, s.items, date))
    .filter((line) => !doneKeys.has(line.source_key) && !taskKeys.has(line.source_key)).length;

  const calendarIds = new Set(visible.filter((s) => s.type === "calendar").map((s) => s.id));
  const first = isoDate(date);
  const range = widgetEventRange(date, input.weekStart);
  const events = input.occurrences
    .filter((o) => calendarIds.has(o.source_id))
    .map((o): WidgetEvent => ({
      key: o.source_key,
      title: o.title,
      date: o.viewer_date ?? o.date,
      start: o.all_day ? null : (o.viewer_start_time ?? o.start_time ?? null),
      end: o.all_day ? null : (o.viewer_end_time ?? o.end_time ?? null),
      allDay: o.all_day,
      done: doneKeys.has(o.source_key),
      tone: o.tone,
      birthday: o.event_kind === "birthday",
    }))
    .filter((e) => e.date >= range.from && e.date <= range.to)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        Number(b.allDay) - Number(a.allDay) ||
        (a.start ?? "").localeCompare(b.start ?? ""),
    )
    .slice(0, MAX_EVENTS);

  const keys = doneKeys instanceof Set ? (doneKeys as Set<string>) : new Set(doneKeys);
  // Workout is back in the app (2026-12-28), but its widgets are not: Android deleted them and iOS keeps them off.
  // The snapshot stays without it until they return; remove this constant to turn it on.
  const WORKOUT_WIDGET = false;
  const workoutSource = WORKOUT_WIDGET ? (active.find((s) => s.type === "workout") ?? null) : null;
  const workout: WidgetWorkout | null = workoutSource
    ? (() => {
        const occ = first;
        const lines = workoutForDate(workoutSource, workoutSource.items, keys, date);
        let lastDate: string | null = null;
        for (const key of keys) {
          try {
            const parsed = parseKey(key);
            if (
              parsed.sourceId !== workoutSource.id ||
              parsed.itemKey.includes(":") ||
              !/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey)
            )
              continue;
            if (parsed.occurrenceKey < occ && (!lastDate || parsed.occurrenceKey > lastDate))
              lastDate = parsed.occurrenceKey;
          } catch {
            /* not a completion key of this shape */
          }
        }
        return {
          sourceId: workoutSource.id,
          title: workoutSource.title,
          ...sourceColor(workoutSource),
          mode: workoutMode(workoutSource),
          date: occ,
          lastDate,
          sessions: lines.map((line) => {
            const entries = sessionEntries(line.item);
            return {
              key: line.source_key,
              title: line.item.title,
              letter: line.letter,
              done: line.done,
              focus:
                typeof line.item.payload.focus === "string" && line.item.payload.focus ? line.item.payload.focus : null,
              exercises: entries.map((e) => e.name),
              entries: entries.slice(0, 20).map((e) => {
                const setKeys = Array.from({ length: e.sets }, (_, j) =>
                  setKey(workoutSource.id, occ, line.item.id, e.id, j),
                );
                const reps =
                  e.repMin && e.repMax && e.repMin !== e.repMax
                    ? `${e.repMin}–${e.repMax}`
                    : ((e.repMax ?? e.repMin)?.toString() ?? null);
                return {
                  id: e.id,
                  name: e.name,
                  sets: e.sets,
                  load: typeof e.load === "number" ? e.load : null,
                  unit: e.unit ?? null,
                  reps,
                  restSec: typeof e.restSec === "number" ? e.restSec : null,
                  setKeys,
                  setsDone: setKeys.map((k) => keys.has(k)),
                };
              }),
            };
          }),
        };
      })()
    : null;

  const shoppingSource = active.find((s) => s.type === "shopping") ?? null;
  const shopping: WidgetShopping | null = shoppingSource
    ? {
        sourceId: shoppingSource.id,
        title: shoppingSource.title,
        ...sourceColor(shoppingSource),
        currency: input.currency || "BRL",
        items: shoppingSource.items
          .filter((i) => !i.hidden)
          .sort((a, b) => a.position - b.position)
          .slice(0, MAX_ITEMS)
          .map((i) => {
            const key = sourceKey(shoppingSource.id, i.id, i.id);
            return { key, title: i.title, qty: shoppingQtde(i), price: shoppingPreco(i), done: keys.has(key) };
          }),
      }
    : null;

  const pickerSource = input.sources.find((s) => s.type === "picker" && !s.hidden) ?? null;
  const picker: WidgetPicker | null = pickerSource
    ? {
        title: pickerSource.title,
        items: pickerSource.items
          .filter((i) => !i.hidden)
          .sort((a, b) => a.position - b.position)
          .slice(0, MAX_ITEMS)
          .map((i) => ({ id: i.id, title: i.title })),
      }
    : null;

  return {
    version: 2,
    account: input.account,
    updatedAt: input.now.getTime(),
    day: first,
    weekStart: weekStart.getDay(),
    locale: input.locale,
    weekdays: Array.from({ length: 7 }, (_, i) =>
      new Intl.DateTimeFormat(input.locale, { weekday: "narrow" }).format(new Date(2024, 0, 7 + i, 12)),
    ),
    theme: input.theme,
    labels: input.labels,
    rhythm,
    rhythmReminders,
    notices,
    workout,
    shopping,
    picker,
    notify: input.notify ?? DEFAULT_NOTIFY_PREFS,
    tasks: {
      date: first,
      ...(taskSources[0] ? sourceColor(taskSources[0]) : { color: null, cat: 3 }),
      items: uniqueTasks,
      upcoming,
    },
    behind,
    events,
    eventSources: [...calendarIds],
    eventRange: range,
    accountStreak:
      input.accountStreak && !input.accountStreak.hidden && !input.hideProgress ? input.accountStreak.current : 0,
    accountCredited: input.accountStreak?.today === first && input.accountStreak.todayCredited,
  };
}

const WIDGET_ROUTES = {
  "/today": "/",
  "/rhythm": "/rhythm",
  "/tasks": "/tasks",
  "/calendar": "/calendar",
  "/now": "/now",
  "/finance": "/finance",
} as const;
export type WidgetDestination =
  { to: (typeof WIDGET_ROUTES)[keyof typeof WIDGET_ROUTES] } | { to: "/source/$sourceId"; sourceId: string };

/** Deep links a widget may open: a fixed screen, or one source page by id. Anything else is ignored. */
export function widgetDestination(raw: string): WidgetDestination | null {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "com.eutimea.app:" ||
      url.hostname !== "widget" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      url.port
    )
      return null;
    if (Object.hasOwn(WIDGET_ROUTES, url.pathname))
      return { to: WIDGET_ROUTES[url.pathname as keyof typeof WIDGET_ROUTES] };
    const source = /^\/source\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname);
    return source ? { to: "/source/$sourceId", sourceId: source[1]! } : null;
  } catch {
    return null;
  }
}

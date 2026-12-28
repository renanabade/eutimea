import { displaySourceTitle } from "@/lib/sourceTitle";
import { useAccountHint } from "@/lib/accountHints";
import { Select } from "@/components/Select";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { AgendaOccurrence } from "@shared/types";
import type { RecurrenceInput } from "@shared/schemas";
import { isoDate, fromIso } from "@shared/occurrence";
import { crossesMidnight, addIsoDays } from "@shared/eventTime";
import { workoutMode, workoutDows } from "@shared/workout";
import { useCalendarAgenda, useGoogleCalendarStatus, useSubscribedCalendarIds } from "@/lib/agenda";
import { useDoneKeys } from "@/lib/completion";
import { useToday } from "@/lib/useToday";
import { useCreateSource, useSources, SOURCE_COLORS, sourceColor, type SourceWithItems } from "@/lib/sources";
import { readTimetable } from "@shared/timetable";
import { isRetiredSource } from "@shared/retiredTools";
import { useActiveScenario, matchScenario } from "@/lib/scenarios";
import { useMembers } from "@/lib/share";
import { localeForDevice } from "@/lib/region";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import { useAccountTemporal } from "@/lib/useTemporal";
import { weekdayOrderFrom } from "@shared/weekStart";
import { useWeekStart } from "./useWeekStart";
import { formatCalendarDay, formatCalendarShort, formatClockRange, formatClock } from "@/lib/temporal";
import { EventDialog, type DialogState } from "./EventDialog";
import { CalendarTransferDialog } from "./CalendarTransferDialog";
import { GoogleCalendarDialog } from "./GoogleCalendarDialog";
import { CalendarManagerDialog } from "./CalendarManagerDialog";
import styles from "./calendar.module.css";

import { CalendarOverlay } from "./CalendarOverlay";
import { CalendarTimeGrid } from "./CalendarTimeGrid";
import { EventDetails } from "./EventDetails";
import { filterCalendarSelection } from "./calendarSelection";
import { projectCalendarSources, isSourceOccurrence } from "./calendarSourceProjection";
import { previousDate, occurrencesInRange } from "./timeLayout";

type CalView = "list" | "day" | "threeDays" | "week" | "month";
const VIEWS: CalView[] = ["list", "day", "threeDays", "week", "month"];
// On mobile there are three: the List (quick lookup), 3 days (the week that fits the screen) and the Month.
const NARROW_VIEWS: CalView[] = ["list", "threeDays", "month"];
const WIDE_QUERY = "(min-width: 900px)";
const WELCOME_HINT = "calendar-welcome";
const VIEW_KEY = "eut:cal_view";
// Routine layers turned on for this screen (source ids or `grade:<id>`). They start off: with all sources the
// mobile month got cluttered. Device preference: does not write to the source or change Today.
const LAYERS_ON_KEY = "eut:cal_layers_on";
// Tasks with a due date are the exception: the layer is born on, and the device only stores who turned it off.
const TASK_LAYERS_OFF_KEY = "eut:cal_task_layers_off";
const LIST_DAYS = 30;

function consumeTimetableStartIntent(): boolean {
  try {
    const key = "eut:calendar:start-intent";
    const requested = sessionStorage.getItem(key) === "create-timetable";
    if (requested) sessionStorage.removeItem(key);
    return requested;
  } catch {
    return false;
  }
}

export function loadView(): CalView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    // The Fortnight left the views; whoever used it lands on Week, the closest.
    if (v === "fortnight") return "week";
    if ((VIEWS as string[]).includes(v ?? "")) return v as CalView;
    // First time: on mobile the List of upcoming days; on wide screens, the Month.
    return window.matchMedia(WIDE_QUERY).matches ? "month" : "list";
  } catch {
    return "month";
  }
}

function loadTaskLayersOff(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TASK_LAYERS_OFF_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

function loadLayersOn(): Set<string> {
  try {
    localStorage.removeItem("eut:cal_layers_off");
    const raw: unknown = JSON.parse(localStorage.getItem(LAYERS_ON_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * The days the view shows. Exported because the PAGE needs to know the range before the grid exists: that is how it
 * fires the agenda fetch in parallel with /sources, instead of waiting for the calendar list to arrive and only
 * then asking (the cascade cost a whole request, ~420ms measured from Brazil). If the page's guess misses the range
 * (only happens with a week starting on a day different from the language default), the cost is one extra request,
 * not an error.
 */
/** Start of the visual week containing `cursor`, with the same `weekStart` as Month and Timetable. */
function weekStartOf(cursor: Date, weekStart: number): Date {
  const day = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 12);
  const back = (day.getDay() - weekStart + 7) % 7;
  day.setDate(day.getDate() - back);
  return day;
}

export function viewDays(view: CalView, cursor: Date, selectedIso: string, weekStart: number): Date[] {
  if (view === "day") return [fromIso(selectedIso)];
  if (view === "threeDays") return Array.from({ length: 3 }, (_, i) => addDays(fromIso(selectedIso), i));
  if (view === "list") return Array.from({ length: LIST_DAYS }, (_, i) => addDays(fromIso(selectedIso), i));
  if (view === "week") {
    const start = weekStartOf(cursor, weekStart);
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }
  const start = gridStart(cursor, weekStart); // month: 6 weeks
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

// ── Routine layers ── Besides calendars, the grid can show what other sources have DATED, without copying anything
// into agenda_events:
//   • planner (Studies): items pinned to payload.date;
//   • cycle (Home): weekly cadence (dow/freq → falls on concrete days);
//   • workout mode "fixed": sessions tied to days of the week (dow);
//   • weekly timetable, identified by `grade:<sourceId>`, read by `readTimetable`.
// Each one turns on and off in "Views and calendars"; tapping an item opens the source itself.

/** Source rule/color (same palette as Today): the user's or the default by position. */
const sourceTone = sourceColor;

/** Does the source have navigable DATED items? (decides whether the layer appears: no hollow UI). */
function hasDatedItems(s: SourceWithItems): boolean {
  const items = s.items.filter((i) => !i.hidden);
  switch (s.type) {
    case "planner":
      return items.some((i) => typeof i.payload.date === "string" && (i.payload.date as string).length > 0);
    case "cycle":
      return items.length > 0; // every cycle item has a weekly cadence
    case "workout":
      return workoutMode(s) === "fixed" && items.some((i) => workoutDows(i).length > 0);
    case "tasks":
      return items.some(
        (i) =>
          (i.payload.state ?? "active") === "active" && (typeof i.payload.date === "string" || !!i.payload.recurrence),
      );
    default:
      return false;
  }
}

/**
 * First day of the MONTH grid containing the 1st of `cursor`'s month: the start day (`weekStart`, 0=Sun…6=Sat)
 * comes from locale/preference (AG8; see weekStart.ts). The Week view uses the same anchor; the Rhythm reset stays
 * on Monday in `mondayOf`, outside this screen.
 */
function gridStart(cursor: Date, weekStart: number): Date {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1, 12);
  const dow = first.getDay(); // 0=dom
  const back = (dow - weekStart + 7) % 7;
  first.setDate(first.getDate() - back);
  return first;
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);
}

/** Sorts the day: all-day first, then by start time. */
function byTime(a: AgendaOccurrence, b: AgendaOccurrence): number {
  const ta = a.all_day || !(a.viewer_start_time ?? a.start_time) ? "" : (a.viewer_start_time ?? a.start_time)!;
  const tb = b.all_day || !(b.viewer_start_time ?? b.start_time) ? "" : (b.viewer_start_time ?? b.start_time)!;
  return ta.localeCompare(tb);
}

const occurrenceViewDate = (o: AgendaOccurrence) => o.viewer_date ?? o.date;
const occurrenceViewStart = (o: AgendaOccurrence) => o.viewer_start_time ?? o.start_time;
const occurrenceViewEnd = (o: AgendaOccurrence) => o.viewer_end_time ?? o.end_time;

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function CalendarGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3.5" y="5" width="17" height="15.5" rx="3" />
      <path d="M8 3v4M16 3v4" strokeLinecap="round" />
    </svg>
  );
}

export function CalendarView({
  sourceId,
  calendarSources,
  onShare,
  shareLabel,
}: {
  sourceId: string;
  calendarSources?: SourceWithItems[];
  /** Sharing your own calendar: the action lives in the calendars panel. */
  onShare?: () => void;
  shareLabel?: string;
}) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const deviceToday = useToday();
  const todayIso = isoDate(deviceToday);
  const locationSearch = useLocation({ select: (location) => location.searchStr });
  const requestedEvent = useMemo(() => {
    const params = new URLSearchParams(locationSearch);
    const id = params.get("event_id");
    const date = params.get("date");
    return id &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(id) &&
      date &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      !Number.isNaN(Date.parse(date))
      ? { id, date }
      : null;
  }, [locationSearch]);
  const openedNotification = useRef<string | null>(null);
  const [view, setView] = useState<CalView>(loadView);
  const [cursor, setCursor] = useState(() => deviceToday);
  const [selected, setSelected] = useState<string>(todayIso); // the day in focus (panel and Day view)
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [details, setDetails] = useState<AgendaOccurrence | null>(null);
  const detailsTrigger = useRef<HTMLElement | null>(null);
  const dayTrigger = useRef<HTMLElement | null>(null);
  const openDetails = (occurrence: AgendaOccurrence, trigger?: HTMLElement) => {
    if (isSourceOccurrence(occurrence)) {
      // A task opens in its board; the rest of the routine, in its own source.
      const primaryTasks = (allSources ?? []).find(
        (s) => s.type === "tasks" && !s.hidden && matchScenario(s, activeScenario),
      );
      if (primaryTasks?.id === occurrence.source_id) void navigate({ to: "/tasks" });
      else void navigate({ to: "/source/$sourceId", params: { sourceId: occurrence.source_id } });
      return;
    }
    const candidate = trigger ?? document.activeElement;
    detailsTrigger.current =
      candidate instanceof HTMLElement && candidate.closest(".eut-cal") ? candidate : dayTrigger.current;
    setDetails(occurrence);
  };
  // "Views and calendars" is a fixed column on wide screens and a sheet that slides up on mobile. The difference is
  // one of COMPONENT (column × modal layer), hence a media query (rule in useMediaQuery.ts).
  const wide = useMediaQuery(WIDE_QUERY);
  const welcome = useAccountHint(WELCOME_HINT);
  // Day and Week do not appear on mobile: whoever arrives with one of them stored lands on the closest.
  useEffect(() => {
    if (!wide && !NARROW_VIEWS.includes(view)) setView(view === "day" ? "list" : "threeDays");
  }, [wide, view]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false); // AG9: month title → navigation
  const swipeFrom = useRef<{ x: number; y: number } | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [gradeFormOpen, setGradeFormOpen] = useState(() => consumeTimetableStartIntent());
  const [gradeTitle, setGradeTitle] = useState("");
  const createGrade = useCreateSource();
  const navigate = useNavigate();
  const [googleResult] = useState<"connected" | "connection_failed" | null>(() => {
    const value = new URLSearchParams(window.location.search).get("google");
    return value === "connected" || value === "connection_failed" ? value : null;
  });
  const [googleOpen, setGoogleOpen] = useState(() => googleResult !== null);

  useEffect(() => {
    if (!googleResult) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("google");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  }, [googleResult]);

  // Layers: which other sources have dated data, through the LENS of the active routine (same as Today).
  const activeScenario = useActiveScenario();
  const { data: allSources } = useSources();
  const datedSources = useMemo<SourceWithItems[]>(
    () =>
      (allSources ?? [])
        .filter((s) => !s.hidden && !isRetiredSource(s) && matchScenario(s, activeScenario) && hasDatedItems(s))
        .sort((a, b) => a.position - b.position),
    [allSources, activeScenario],
  );
  const gradeSources = useMemo<SourceWithItems[]>(
    () =>
      (allSources ?? [])
        .filter(
          (s) =>
            !s.hidden && !isRetiredSource(s) && matchScenario(s, activeScenario) && readTimetable(s.config).length > 0,
        )
        .sort((a, b) => a.position - b.position),
    [allSources, activeScenario],
  );
  const [storedLayersOn, setLayersOn] = useState<Set<string>>(loadLayersOn);
  const [taskLayersOff, setTaskLayersOff] = useState<Set<string>>(loadTaskLayersOff);
  const taskSourceIds = useMemo(
    () => new Set((allSources ?? []).filter((s) => s.type === "tasks").map((s) => s.id)),
    [allSources],
  );
  const layersOn = useMemo(() => {
    const on = new Set(storedLayersOn);
    for (const id of taskSourceIds) if (!taskLayersOff.has(id)) on.add(id);
    return on;
  }, [storedLayersOn, taskLayersOff, taskSourceIds]);
  const toggleLayer = (key: string) => {
    if (taskSourceIds.has(key))
      return setTaskLayersOff((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        try {
          localStorage.setItem(TASK_LAYERS_OFF_KEY, JSON.stringify([...next]));
        } catch {
          /* session */
        }
        return next;
      });
    setLayersOn((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(LAYERS_ON_KEY, JSON.stringify([...next]));
      } catch {
        /* session */
      }
      return next;
    });
  };
  // Shared pages show a single calendar, without the routine layers of whoever opens them.
  const layers = useMemo(
    () =>
      calendarSources
        ? [
            ...datedSources.filter((source) => layersOn.has(source.id)).map((source) => ({ source, grade: false })),
            ...gradeSources
              .filter((source) => layersOn.has(`grade:${source.id}`))
              .map((source) => ({ source, grade: true })),
          ]
        : [],
    [calendarSources, datedSources, gradeSources, layersOn],
  );

  // On the main route we receive the WHOLE own collection, including hidden calendars so they can be shown again.
  // Shared pages still have a single source.
  const calSource = useMemo(() => (allSources ?? []).find((s) => s.id === sourceId) ?? null, [allSources, sourceId]);
  const calendars = useMemo(
    () => (calendarSources ?? (calSource ? [calSource] : [])).slice().sort((a, b) => a.position - b.position),
    [calendarSources, calSource],
  );
  // Filters in this view do not write hidden on the source or change another person's Today. With no local choice,
  // we respect the existing preference, including the manager's.
  const [calendarVisibility, setCalendarVisibility] = useState<Map<string, boolean>>(() => new Map());
  const visibleCalendars = useMemo(
    () =>
      calendarSources
        ? calendars.filter(
            (source) => calendarVisibility.get(source.id) ?? (source.shared_role === "member" || !source.hidden),
          )
        : calendars,
    [calendarSources, calendars, calendarVisibility],
  );
  const visibleCalendarIds = useMemo(() => visibleCalendars.map((source) => source.id), [visibleCalendars]);
  // Quick create never silently lands in someone else's calendar just because its position came first. The shared
  // one remains available through explicit choice in the dialog. A calendar subscribed by link is read-only: it
  // never receives a new event or an import (#75).
  const subscribedIds = useSubscribedCalendarIds();
  const writableCalendars = useMemo(
    () => calendars.filter((source) => !subscribedIds.has(source.id)),
    [calendars, subscribedIds],
  );
  const eventSourceId =
    visibleCalendars.find((source) => source.shared_role !== "member" && !subscribedIds.has(source.id))?.id ??
    visibleCalendars.find((source) => !subscribedIds.has(source.id))?.id ??
    writableCalendars.find((source) => source.shared_role !== "member")?.id ??
    writableCalendars[0]?.id ??
    sourceId;
  const eventSource = calendars.find((source) => source.id === eventSourceId) ?? calSource;
  const calendarById = useMemo(() => new Map(calendars.map((source) => [source.id, source])), [calendars]);
  const displaySourceById = useMemo(
    () => new Map([...datedSources, ...gradeSources, ...calendars].map((source) => [source.id, source])),
    [datedSources, gradeSources, calendars],
  );
  const members = useMembers(sourceId, !!calSource?.shared_role, "calendar");
  const assigneeNames = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.user_id, member.name || t("share.someone")])),
    [members.data, t],
  );

  const pickView = (v: CalView) => {
    // List = upcoming days from today. Without this, a day tapped in Month (e.g. the 25th) became the start of the
    // List and skipped today.
    if (v === "list") {
      setSelected(todayIso);
      setCursor(fromIso(todayIso));
    } else {
      setCursor(fromIso(selected));
    }
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* session */
    }
  };

  // The visual week follows Settings (or, on automatic, the device convention). The Rhythm reset stays on Monday,
  // independently of the grid the person sees.
  const weekStart = useWeekStart();
  const weekdayOrder = useMemo(() => weekdayOrderFrom(weekStart), [weekStart]);

  // ---- the view's days ---
  const days = useMemo<Date[]>(
    () => viewDays(view, cursor, selected, weekStart),
    [view, selected, cursor.getTime(), weekStart],
  );

  // accessible grid (role=grid): cells group into ROWS of 7 (role=row), each slice being a week. display:contents
  // keeps the CSS grid layout intact (E18/T8).
  const weeks = useMemo<Date[][]>(() => {
    const out: Date[][] = [];
    for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7));
    return out;
  }, [days]);

  const rangeFrom = isoDate(days[0]!);
  const rangeTo = isoDate(days[days.length - 1]!);

  // The Calendar projects appointments in the account's time zone (Settings), the same as Today and the Assistant.
  const deviceTimeZone = useAccountTimeZone();

  // The common query brings everything; this view's selection filters locally, including zero. The hook uses [] as
  // a full fetch, so we do not delegate the empty selection to it.
  const { data: agendaOccurrences } = useCalendarAgenda([], previousDate(rangeFrom), rangeTo, deviceTimeZone);
  const occurrences = useMemo(
    () => filterCalendarSelection(agendaOccurrences ?? [], visibleCalendarIds),
    [agendaOccurrences, visibleCalendarIds],
  );
  // Resolve a tap through the authenticated agenda, including hidden calendars, never from notification text.
  const notificationAgenda = useCalendarAgenda(
    [],
    requestedEvent ? previousDate(requestedEvent.date) : rangeFrom,
    requestedEvent ? isoDate(addDays(fromIso(requestedEvent.date), 1)) : rangeTo,
    deviceTimeZone,
  );
  useEffect(() => {
    if (!requestedEvent) return;
    const key = `${requestedEvent.id}:${requestedEvent.date}`;
    if (openedNotification.current === key) return;
    const occurrence = notificationAgenda.data?.find(
      (item) => item.event_id === requestedEvent.id && item.date === requestedEvent.date,
    );
    if (!occurrence) return;
    openedNotification.current = key;
    setCursor(fromIso(occurrenceViewDate(occurrence)));
    setSelected(occurrenceViewDate(occurrence));
    setDetails(occurrence);
  }, [requestedEvent, notificationAgenda.data]);
  const googleStatus = useGoogleCalendarStatus();
  const { data: doneKeys } = useDoneKeys("");

  const sourceOccurrences = useMemo(() => projectCalendarSources(layers, days), [layers, days]);
  const displayOccurrences = useMemo(() => [...occurrences, ...sourceOccurrences], [occurrences, sourceOccurrences]);

  const byDay = useMemo(() => {
    const m = new Map<string, AgendaOccurrence[]>();
    for (const o of displayOccurrences) {
      const date = occurrenceViewDate(o);
      const list = m.get(date) ?? [];
      list.push(o);
      m.set(date, list);
      // Crossing midnight: Week already splits the block via layoutDay; Month/List also need the second day,
      // otherwise 23h–1h disappears on Friday and only appears on Thursday.
      const start = occurrenceViewStart(o);
      const end = occurrenceViewEnd(o);
      if (!o.all_day && crossesMidnight(start, end)) {
        const next = addIsoDays(date, 1);
        const nextList = m.get(next) ?? [];
        nextList.push(o);
        m.set(next, nextList);
      }
    }
    for (const list of m.values()) list.sort(byTime);
    return m;
  }, [displayOccurrences]);

  const eventColor = (sourceIdForEvent: string) =>
    sourceTone(displaySourceById.get(sourceIdForEvent) ?? eventSource ?? { color: null, position: 0 });

  // --- Google: quiet STATE, not a button ---
  // Whoever already syncs wants to know at a glance that it is up to date. The state lives in the Google group of
  // "Views and calendars" and only RISES to the notice bar when it requires action (reconnect).
  const google = googleStatus.data;
  const googleConnected = !!google?.connected;
  const googleSourceId = google?.source_id ?? null;
  const googleNeedsReconnect = googleConnected && !!google?.needs_reconnect;
  const googleSyncedAt = useMemo(() => {
    if (!google?.last_synced_at) return null;
    const when = new Date(`${google.last_synced_at}Z`);
    const locale = localeForDevice(i18n.language);
    const sameDay = isoDate(when) === todayIso;
    return new Intl.DateTimeFormat(
      locale,
      sameDay ? { timeStyle: "short" } : { dateStyle: "short", timeStyle: "short" },
    ).format(when);
  }, [google?.last_synced_at, i18n.language, todayIso]);
  const googleState: "reconnect" | "problem" | "synced" | "starting" = googleNeedsReconnect
    ? "reconnect"
    : google?.error
      ? "problem"
      : googleSyncedAt
        ? "synced"
        : "starting";
  const googleStateLabel =
    googleState === "synced"
      ? t("calendar.google.state.synced", { time: googleSyncedAt })
      : t(`calendar.google.state.${googleState}`);

  // ---- title and navigation in the view's step ---
  const fmtDay = (d: Date) => cap(formatCalendarDay(d, i18n.language, temporal));
  const fmtShort = (d: Date) => formatCalendarShort(d, i18n.language, temporal);
  const monthName = (d: Date) =>
    cap(new Intl.DateTimeFormat(localeForDevice(i18n.language), { month: "long" }).format(d));

  // screen reader labels (E18/T8): the date + the day's summary; the event + its tone
  const eventsPhrase = (n: number) =>
    n === 0 ? t("calendar.noEvents") : n === 1 ? t("calendar.oneEvent") : t("calendar.nEvents", { count: n });
  const dayCellLabel = (d: Date, n: number) => `${fmtDay(d)}, ${eventsPhrase(n)}`;
  const chipLabel = (o: AgendaOccurrence, done: boolean) => {
    const start = occurrenceViewStart(o);
    const end = occurrenceViewEnd(o);
    const time = o.all_day || !start ? t("calendar.allDay") : formatClockRange(start, end, i18n.language, temporal);
    const parts = [
      displaySourceById.get(o.source_id)?.title,
      time,
      o.event_kind === "birthday" ? t("calendar.birthday.of", { name: o.title }) : o.title,
    ];
    if (o.location) parts.push(o.location);
    if (o.tone) parts.push(t(`calendar.tone.${o.tone}`));
    if (done) parts.push(t("calendar.markedDone"));
    return parts.filter(Boolean).join(", ");
  };

  // Two-part title, like "Today": the big name and the small context beside or below.
  const selectedDate = fromIso(selected);
  // On mobile every view carries the month name in the title: the columns and the day header already say which days
  // they are. A range ("9 de out. – 11 de out.") was cut by the buttons beside it, and the day title in two lines
  // made the views jump in height when switching.
  const rangeMonths = () => {
    const first = view === "day" || view === "list" ? selectedDate : days[0]!;
    const last = view === "day" || view === "list" ? selectedDate : days[days.length - 1]!;
    if (first.getMonth() === last.getMonth()) return monthName(first);
    const short = new Intl.DateTimeFormat(localeForDevice(i18n.language), { month: "short" });
    return `${cap(short.format(first).replace(/\.$/, ""))} – ${short.format(last).replace(/\.$/, "")}`;
  };
  const titleMain =
    view === "month"
      ? monthName(cursor)
      : !wide
        ? rangeMonths()
        : view === "list"
          ? monthName(selectedDate)
          : view === "day"
            ? cap(
                new Intl.DateTimeFormat(localeForDevice(i18n.language), { weekday: "long" })
                  .format(selectedDate)
                  .replace(/\.$/, ""),
              ) +
              ", " +
              selectedDate.getDate()
            : `${fmtShort(days[0]!)} – ${fmtShort(days[days.length - 1]!)}`;
  // On mobile the current year leaves the title, so the top fits in one line (like Google Calendar).
  const titleNote =
    view === "month"
      ? !wide && cursor.getFullYear() === deviceToday.getFullYear()
        ? ""
        : String(cursor.getFullYear())
      : view === "day" && wide
        ? `${monthName(selectedDate).toLowerCase()} ${selectedDate.getFullYear()}`
        : wide && view !== "list"
          ? "" // the wide title's range already includes the year
          : !wide && selectedDate.getFullYear() === deviceToday.getFullYear()
            ? ""
            : String(selectedDate.getFullYear());

  const shift = (delta: number) => {
    if (view === "day" || view === "threeDays" || view === "list") {
      const step = view === "day" ? 1 : view === "threeDays" ? 3 : LIST_DAYS;
      setSelected((s) => isoDate(addDays(fromIso(s), delta * step)));
      return;
    }
    if (view === "month") {
      setCursor((c) => {
        const next = new Date(c.getFullYear(), c.getMonth() + delta, 1, 12);
        const nextIso = isoDate(next);
        setSelected(todayIso.slice(0, 7) === nextIso.slice(0, 7) ? todayIso : nextIso);
        return next;
      });
      return;
    }
    setCursor((c) => addDays(c, delta * 7));
    setSelected((s) => isoDate(addDays(fromIso(s), delta * 7)));
  };

  const goToday = () => {
    setCursor(fromIso(todayIso));
    setSelected(todayIso);
  };

  // AG9: the month title becomes navigation: clicking opens two discreet selects (month/year); choosing one
  // navigates and closes (same "where the selected day lands" logic as `shift`).
  const goToMonth = (year: number, month: number) => {
    const next = new Date(year, month, 1, 12);
    setCursor(next);
    const nextIso = isoDate(next);
    setSelected(todayIso.slice(0, 7) === nextIso.slice(0, 7) ? todayIso : nextIso);
    setMonthPickerOpen(false);
  };
  const monthNames = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) =>
        cap(new Intl.DateTimeFormat(localeForDevice(i18n.language), { month: "long" }).format(new Date(2020, i, 1))),
      ),
    [i18n.language],
  );
  const weekdayLabels = useMemo(
    () =>
      Array.from({ length: 7 }, (_, day) =>
        new Intl.DateTimeFormat(localeForDevice(i18n.language), { weekday: "short" }).format(
          new Date(2020, 5, 7 + day),
        ),
      ),
    [i18n.language],
  );
  const thisYear = new Date().getFullYear();
  const yearOptions = useMemo(() => Array.from({ length: 21 }, (_, i) => thisYear - 10 + i), [thisYear]);

  const [dayOpen, setDayOpen] = useState(false);
  const openDay = (iso: string, trigger?: HTMLElement | null) => {
    dayTrigger.current = trigger ?? null;
    setSelected(iso);
    setDayOpen(true);
  };
  const selectedList = byDay.get(selected) ?? [];

  const occurrenceTime = (o: AgendaOccurrence) =>
    o.event_kind === "birthday"
      ? t("calendar.birthday.label")
      : o.all_day || !occurrenceViewStart(o)
        ? t("calendar.allDay")
        : formatClock(occurrenceViewStart(o)!, i18n.language, temporal);
  const occurrenceSub = (o: AgendaOccurrence) => {
    const rule = (o.recurrence as RecurrenceInput | null) ?? null;
    const end = occurrenceViewEnd(o);
    return [
      calendars.length > 1 || isSourceOccurrence(o) ? displaySourceById.get(o.source_id)?.title : null,
      !o.all_day && end ? t("calendar.untilTime", { time: formatClock(end, i18n.language, temporal) }) : null,
      o.location || null,
      o.time_zone && o.viewer_start_time ? o.time_zone : null,
      rule ? t(`calendar.repeats.${rule.freq}`) : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  /**
   * One appointment row, the same in the list, the open day and the panel: the calendar color dot, the name and
   * context, and the time on the right. Color never paints the background.
   */
  const occurrenceRow = (o: AgendaOccurrence, onPick: () => void) => {
    const done = doneKeys?.has(o.source_key) ?? false;
    const sub = occurrenceSub(o);
    return (
      <button
        key={o.source_key + o.date}
        type="button"
        className="eut-cal-row"
        data-kind={o.event_kind ?? "event"}
        data-done={done ? "1" : "0"}
        style={{ "--cal-col": eventColor(o.source_id) } as CSSProperties}
        aria-label={chipLabel(o, done)}
        onClick={onPick}
      >
        <span className="eut-cal-row-dot" aria-hidden="true" />
        <span className="eut-cal-row-copy">
          <span className="eut-cal-row-name">
            {o.event_kind === "birthday" ? t("calendar.birthday.of", { name: o.title }) : o.title}
          </span>
          {sub && <span className="eut-cal-row-sub">{sub}</span>}
          {o.assignee_id && assigneeNames.has(o.assignee_id) && (
            <span className="eut-cal-row-sub">
              {t("share.assignee.short", { name: assigneeNames.get(o.assignee_id) })}
            </span>
          )}
        </span>
        <span className="eut-cal-row-time">{occurrenceTime(o)}</span>
      </button>
    );
  };

  // AG7: 2 rows + "+N" fit comfortably in the FIXED height of the month cell (calendar.module.css); more than that
  // and the cell overflowed, invading the week below.
  const maxChips = 2;

  // The day query only takes the screen when requested and yields to details/editing.
  const showDayPanel = dayOpen && !dialog && !details;

  const submitGrade = () => {
    const title = gradeTitle.trim();
    if (!title || createGrade.isPending) return;
    createGrade.mutate(
      {
        type: "timetable",
        title,
        color: SOURCE_COLORS[(allSources?.length ?? 0) % SOURCE_COLORS.length],
        config: { timetable: [] },
        category_ids: [],
      },
      {
        onSuccess: ({ source }) => {
          setGradeFormOpen(false);
          setGradeTitle("");
          // Layers are born off; on create, turn this one on so the Sun 8–9h slot already appears.
          setLayersOn((current) => {
            const next = new Set(current);
            next.add(`grade:${source.id}`);
            try {
              localStorage.setItem(LAYERS_ON_KEY, JSON.stringify([...next]));
            } catch {
              /* session */
            }
            return next;
          });
          void navigate({ to: "/source/$sourceId", params: { sourceId: source.id } });
        },
      },
    );
  };

  // --- Views and calendars ---
  // Calendars are grouped by origin: eutimea's, what receives Google and those other people shared. Checking shows
  // or hides on this screen only.
  const calendarGroups = calendarSources
    ? [
        {
          key: "eutimea",
          title: t("calendar.groups.eutimea"),
          items: calendars.filter((c) => c.id !== googleSourceId && c.shared_role !== "member"),
        },
        { key: "google", title: "Google", items: calendars.filter((c) => c.id === googleSourceId) },
        {
          key: "shared",
          title: t("calendar.groups.shared"),
          items: calendars.filter((c) => c.id !== googleSourceId && c.shared_role === "member"),
        },
      ].filter((group) => group.items.length > 0)
    : [];
  const closePanel = () => {
    if (!wide) setPanelOpen(false);
  };
  const pickRow = (key: string, name: string, color: string, on: boolean, onToggle: () => void) => (
    <button
      key={key}
      type="button"
      role="checkbox"
      aria-checked={on}
      className="eut-cal-pick"
      data-on={on ? "1" : "0"}
      style={{ "--cal-col": color } as CSSProperties}
      onClick={onToggle}
    >
      <span className="eut-cal-pick-dot" aria-hidden="true" />
      <span className="eut-cal-pick-name">{name}</span>
      <span className="eut-cal-pick-ring" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </span>
    </button>
  );
  const group = (key: string, title: string, note: ReactNode, children: ReactNode) => (
    <section key={key} className="eut-cal-group" data-group={key} aria-label={title}>
      <div className="eut-cal-group-head">
        <CalendarGlyph />
        <span className="eut-cal-group-title">{title}</span>
        {note}
      </div>
      {children}
    </section>
  );
  // The views are always at hand, outside settings: a bar under the title on mobile and in the header on wide
  // screens. The panel holds only calendars, layers and actions.
  const viewPicker = (
    <div className="eut-cal-viewseg" role="radiogroup" aria-label={t("calendar.viewLabel")}>
      {(wide ? VIEWS : NARROW_VIEWS).map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={view === v}
          data-active={view === v ? "1" : "0"}
          onClick={() => pickView(v)}
        >
          {t(`calendar.view.${v}`)}
        </button>
      ))}
    </div>
  );
  const panel = (
    <div className="eut-cal-panel">
      {calendarGroups.map((g) =>
        group(
          g.key,
          g.title,
          g.key === "google" && googleConnected ? (
            <button
              type="button"
              className="eut-cal-group-note"
              data-state={googleState}
              title={googleStateLabel}
              onClick={() => {
                closePanel();
                setGoogleOpen(true);
              }}
            >
              {googleStateLabel}
            </button>
          ) : null,
          g.items.map((calendar) => {
            const visible = visibleCalendarIds.includes(calendar.id);
            return pickRow(calendar.id, calendar.title, sourceTone(calendar), visible, () =>
              setCalendarVisibility((current) => new Map(current).set(calendar.id, !visible)),
            );
          }),
        ),
      )}
      {calendarSources && visibleCalendarIds.length === 0 && (
        <p className="eut-cal-filter-empty" role="status">
          {t("calendar.calendars.noneSelected", "Selecione um calendário ou mostre todos para ver seus eventos.")}
        </p>
      )}

      {calendarSources &&
        group(
          "layers",
          t("calendar.groups.layers"),
          null,
          <>
            {datedSources.map((source) =>
              pickRow(source.id, displaySourceTitle(source, t), sourceTone(source), layersOn.has(source.id), () =>
                toggleLayer(source.id),
              ),
            )}
            {gradeSources.map((source) => {
              const key = `grade:${source.id}`;
              const on = layersOn.has(key);
              const color = sourceTone(source);
              const name = t("calendar.layers.gradeOf", { name: source.title });
              // The name opens the timetable; the ring turns the layer on/off: the single toggle-only button left
              // the row "not clickable" for whoever wanted to edit Sun 8–9h.
              return (
                <div
                  key={key}
                  className="eut-cal-pick"
                  data-on={on ? "1" : "0"}
                  style={{ "--cal-col": color } as CSSProperties}
                >
                  <span className="eut-cal-pick-dot" aria-hidden="true" />
                  <button
                    type="button"
                    className="eut-cal-pick-name eut-cal-pick-open"
                    onClick={() => {
                      closePanel();
                      void navigate({ to: "/source/$sourceId", params: { sourceId: source.id } });
                    }}
                  >
                    {name}
                  </button>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    aria-label={name}
                    className="eut-cal-pick-ring"
                    onClick={() => toggleLayer(key)}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="12"
                      height="12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  </button>
                </div>
              );
            })}
            {datedSources.length === 0 && gradeSources.length === 0 && (
              <p className="eut-cal-group-empty">{t("calendar.groups.layersEmpty")}</p>
            )}
            {gradeFormOpen ? (
              <form
                className="eut-cal-grade-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitGrade();
                }}
              >
                <label>
                  <span>{t("calendar.layers.gradeName")}</span>
                  <input
                    autoFocus
                    maxLength={160}
                    value={gradeTitle}
                    placeholder={t("calendar.layers.gradeNamePlaceholder")}
                    onChange={(event) => setGradeTitle(event.target.value)}
                  />
                </label>
                <button type="submit" disabled={!gradeTitle.trim() || createGrade.isPending}>
                  {t("calendar.layers.createGrade")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGradeFormOpen(false);
                    setGradeTitle("");
                  }}
                >
                  {t("common.cancel")}
                </button>
                {createGrade.isError && <p role="alert">{t("timetable.createError")}</p>}
              </form>
            ) : (
              <button type="button" className="eut-cal-group-add" onClick={() => setGradeFormOpen(true)}>
                {t("calendar.layers.newGrade")}
              </button>
            )}
          </>,
        )}

      <div className="eut-cal-panel-actions">
        {calendarSources && (
          <button
            type="button"
            onClick={() => {
              closePanel();
              setManagerOpen(true);
            }}
          >
            {t("calendar.calendars.title")}
          </button>
        )}
        {onShare && (
          <button
            type="button"
            onClick={() => {
              closePanel();
              onShare();
            }}
          >
            {shareLabel}
          </button>
        )}
        {!googleConnected && (
          <button
            type="button"
            onClick={() => {
              closePanel();
              setGoogleOpen(true);
            }}
          >
            {t("calendar.google.connect")}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            closePanel();
            setTransferOpen(true);
          }}
        >
          {t("calendar.transfer.open")}
        </button>
        <button
          type="button"
          onClick={() => {
            closePanel();
            setDialog({ mode: "create", date: selected, kind: "birthday" });
          }}
        >
          {t("calendar.birthday.new")}
        </button>
      </div>
    </div>
  );

  const monthTitle =
    (view === "month" || view === "list") && monthPickerOpen ? (
      <div
        className="eut-cal-monthpicker"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setMonthPickerOpen(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setMonthPickerOpen(false);
        }}
      >
        <Select
          className="eut-dropdown-field"
          ariaLabel={t("calendar.view.month")}
          value={String(cursor.getMonth())}
          options={monthNames.map((name, i) => ({ value: String(i), label: name }))}
          onChange={(v) => goToMonth(cursor.getFullYear(), Number(v))}
        />
        <Select
          className="eut-dropdown-field"
          ariaLabel={t("calendar.year")}
          value={String(cursor.getFullYear())}
          options={yearOptions.map((y) => ({ value: String(y), label: String(y) }))}
          onChange={(v) => goToMonth(Number(v), cursor.getMonth())}
        />
        <button
          type="button"
          className="eut-cal-monthpicker-close"
          aria-label={t("calendar.close")}
          title={t("calendar.close")}
          onClick={() => setMonthPickerOpen(false)}
        >
          ✕
        </button>
      </div>
    ) : (
      <button
        type="button"
        className="eut-cal-title"
        data-stack={view === "day" && wide ? "1" : "0"}
        disabled={view !== "month" && view !== "list"}
        onClick={() => setMonthPickerOpen(true)}
      >
        <span className="eut-cal-title-main">{titleMain}</span>
        {titleNote && <span className="eut-cal-title-note">{titleNote}</span>}
        {(view === "month" || view === "list") && (
          <span className="eut-cal-title-chevron" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </span>
        )}
      </button>
    );

  // List: only days with something, each with its title; on today's, the NOW line separates what has passed from
  // what is coming.
  const nowClock = `${String(new Date().getHours()).padStart(2, "0")}:${String(new Date().getMinutes()).padStart(2, "0")}`;
  const tomorrowIso = isoDate(addDays(fromIso(todayIso), 1));
  const listView = () => {
    const listDays = days.map(isoDate).filter((iso) => (byDay.get(iso)?.length ?? 0) > 0);
    if (listDays.length === 0) return <p className="eut-cal-list-empty">{t("calendar.list.empty")}</p>;
    return (
      <div className="eut-cal-list">
        {listDays.map((iso) => {
          const items = byDay.get(iso)!;
          const d = fromIso(iso);
          const heading =
            iso === todayIso ? t("calendar.today") : iso === tomorrowIso ? t("calendar.tomorrow") : fmtDay(d);
          const nowAt =
            iso === todayIso
              ? items.findIndex((o) => !o.all_day && !!occurrenceViewStart(o) && occurrenceViewStart(o)! >= nowClock)
              : -1;
          return (
            <section key={iso} className="eut-cal-list-day" aria-label={fmtDay(d)}>
              <h3 className="eut-cal-list-head">
                <span>{heading}</span>
                {(iso === todayIso || iso === tomorrowIso) && <span className="eut-cal-list-note">{fmtDay(d)}</span>}
              </h3>
              <div className="eut-cal-card eut-cal-rows">
                {items.map((o, i) => (
                  <div key={o.source_key + o.date} className="eut-cal-row-wrap">
                    {i === nowAt && (
                      <div className="eut-cal-now" role="presentation">
                        <span>{t("calendar.now")}</span>
                      </div>
                    )}
                    {occurrenceRow(o, () => {
                      setSelected(iso);
                      openDetails(o);
                    })}
                  </div>
                ))}
                {iso === todayIso && nowAt === -1 && items.some((o) => !o.all_day && !!occurrenceViewStart(o)) && (
                  <div className="eut-cal-now" role="presentation">
                    <span>{t("calendar.now")}</span>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    );
  };

  return (
    <div
      className={`${styles.page} eut-cal`}
      data-wide={wide ? "1" : "0"}
      data-fab={!wide && view !== "month" ? "1" : undefined}
    >
      <div className="eut-cal-head">
        {wide && (
          <button type="button" className="eut-cal-stepbtn" onClick={() => shift(-1)} aria-label={t("calendar.prev")}>
            ‹
          </button>
        )}
        {monthTitle}
        {wide && (
          <button type="button" className="eut-cal-stepbtn" onClick={() => shift(1)} aria-label={t("calendar.next")}>
            ›
          </button>
        )}
        <span className="eut-cal-bar-gap" />
        <button type="button" className="eut-cal-pill" onClick={goToday}>
          {t("calendar.today")}
        </button>
        {!wide && (
          <button
            type="button"
            className="eut-cal-pill eut-cal-pill--icon"
            aria-haspopup="dialog"
            aria-label={t("calendar.panel.title")}
            onClick={() => setPanelOpen(true)}
          >
            <CalendarGlyph />
            <span className="eut-cal-pill-label">{t("calendar.panel.title")}</span>
          </button>
        )}
        {calendarSources && (
          <button
            type="button"
            className="eut-cal-pill"
            onClick={() => {
              // Also counts a timetable still without times: whoever just created one needs to reach it.
              const grades = (allSources ?? []).filter(
                (source) =>
                  source.type === "timetable" &&
                  !source.hidden &&
                  !source.archived_at &&
                  source.shared_role !== "member",
              );
              if (grades.length === 1) {
                void navigate({ to: "/source/$sourceId", params: { sourceId: grades[0]!.id } });
                return;
              }
              setGradeFormOpen(grades.length === 0);
              setPanelOpen(true);
            }}
          >
            <span className="eut-cal-pill-label">{t("source.type.timetable")}</span>
          </button>
        )}
        {/* In the mobile month, the grid takes the screen down to the bottom: the floating button covered the
           last days. The action moves up to the bar, with the same single tap. */}
        {!wide && view === "month" && (
          <button
            type="button"
            className="eut-cal-pill eut-cal-pill--icon eut-cal-add"
            aria-label={t("calendar.newEvent")}
            onClick={() => setDialog({ mode: "create", date: selected })}
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span className="eut-cal-pill-label" aria-hidden="true">
              {t("calendar.newEvent")}
            </span>
          </button>
        )}
        {wide && viewPicker}
        {wide && (
          <button type="button" className="eut-cal-new" onClick={() => setDialog({ mode: "create", date: selected })}>
            {t("calendar.newEvent")}
          </button>
        )}
      </div>
      {!wide && viewPicker}

      {/* First open: the screen's proposal. The calendar the person already uses remains the main one; here it
         appears alongside the day. Disappears on connecting, subscribing or dismissing. */}
      {!welcome.seen && !googleConnected && (calendarSources?.length ?? 1) <= 1 && (
        <section className="eut-cal-welcome" aria-label={t("calendar.welcome.title")}>
          <p className="eut-cal-welcome-title">{t("calendar.welcome.title")}</p>
          <p className="eut-cal-welcome-body">{t("calendar.welcome.body")}</p>
          <div className="eut-cal-welcome-actions">
            <button type="button" className="eut-btn-solid" onClick={() => setGoogleOpen(true)}>
              {t("calendar.google.connect")}
            </button>
            <button type="button" className="eut-btn-outline" onClick={() => setTransferOpen(true)}>
              {t("calendar.welcome.other")}
            </button>
            <button type="button" className="eut-cal-welcome-skip" onClick={welcome.dismiss}>
              {t("reminderOffer.notNow")}
            </button>
          </div>
        </section>
      )}

      {/* Only what REQUIRES action comes up here. "Did not update just now" resolves itself and stays quiet in
         the Google group; reconnecting depends on the person, so it appears. */}
      {googleNeedsReconnect && (
        <p className="eut-cal-google-alert" role="status">
          <span>{t("calendar.google.reconnectRequired")}</span>
          <button type="button" className="eut-cal-google-alert-btn" onClick={() => setGoogleOpen(true)}>
            {t("calendar.google.reconnect")}
          </button>
        </p>
      )}

      <div className="eut-cal-layout">
        {wide && (
          <aside className="eut-cal-aside" aria-label={t("calendar.panel.title")}>
            {panel}
          </aside>
        )}

        <div
          className="eut-cal-body"
          data-view={view}
          // Swiping sideways changes the period, like the arrows on wide screens. Where the content scrolls
          // sideways (the week in hours), the swipe belongs to that scroll.
          onTouchStart={(e) => {
            let scrollsSideways = false;
            for (let el = e.target as HTMLElement | null; el && el !== e.currentTarget; el = el.parentElement) {
              const overflow = getComputedStyle(el).overflowX;
              if ((overflow === "auto" || overflow === "scroll") && el.scrollWidth > el.clientWidth + 1) {
                scrollsSideways = true;
                break;
              }
            }
            swipeFrom.current =
              e.touches.length === 1 && !scrollsSideways
                ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY }
                : null;
          }}
          onTouchEnd={(e) => {
            const from = swipeFrom.current;
            swipeFrom.current = null;
            const touch = e.changedTouches[0];
            if (!from || !touch) return;
            const dx = touch.clientX - from.x,
              dy = touch.clientY - from.y;
            if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shift(dx < 0 ? 1 : -1);
          }}
        >
          {view === "list" ? (
            listView()
          ) : view !== "month" ? (
            <div className="eut-cal-card eut-cal-timecard">
              <CalendarTimeGrid
                days={days}
                occurrences={displayOccurrences}
                color={eventColor}
                sourceName={
                  calendars.length > 1 || layers.length > 0
                    ? (occurrence) => displaySourceById.get(occurrence.source_id)?.title
                    : undefined
                }
                onEvent={openDetails}
                onCreate={(date, startTime, endTime) => setDialog({ mode: "create", date, startTime, endTime })}
              />
            </div>
          ) : (
            // accessible grid: role=grid > row(header) + rowgroup > row(week) > gridcell. Each day is a <button>
            // (opens the day); each event is a <button> (details): all keyboard operable, with aria-label (E18/T8).
            <div className="eut-cal-card eut-cal-gridwrap" role="grid" aria-label={t("calendar.gridLabel")}>
              <div className="eut-cal-weekdays" role="row">
                {weekdayOrder.map((d) => (
                  <span key={d} role="columnheader" className="eut-cal-weekday" aria-label={weekdayLabels[d]}>
                    <span className="eut-cal-weekday-full" aria-hidden="true">
                      {weekdayLabels[d]}
                    </span>
                    <span className="eut-cal-weekday-compact" aria-hidden="true">
                      {weekdayLabels[d]?.slice(0, 1)}
                    </span>
                  </span>
                ))}
              </div>

              <div className="eut-cal-grid" data-view={view} role="rowgroup">
                {weeks.map((week, wi) => (
                  <div key={wi} className="eut-cal-week" role="row">
                    {week.map((d) => {
                      const iso = isoDate(d);
                      const inMonth = d.getMonth() === cursor.getMonth();
                      const list = byDay.get(iso) ?? [];
                      return (
                        <div
                          key={iso}
                          className="eut-cal-cell"
                          role="gridcell"
                          data-other={inMonth ? "0" : "1"}
                          data-today={iso === todayIso ? "1" : "0"}
                          data-selected={iso === selected ? "1" : "0"}
                          data-empty={list.length === 0 ? "1" : "0"}
                          onClick={(e) => openDay(iso, e.currentTarget.querySelector("button"))}
                        >
                          <button
                            type="button"
                            className="eut-cal-daynum"
                            aria-label={dayCellLabel(d, list.length)}
                            aria-current={iso === todayIso ? "date" : undefined}
                            aria-pressed={iso === selected}
                            onClick={(e) => {
                              e.stopPropagation();
                              openDay(iso, e.currentTarget);
                            }}
                          >
                            {d.getDate()}
                          </button>
                          {/* On mobile the month items are read-only: a finger cannot hit a 50px name, so the
                             whole tap opens the day, and from there you choose the appointment (before, tapping
                             on an item opened its source). */}
                          {/* On mobile the month shows only appointments by name; routines (layers) become dots
                             in the source color, without text: with everything written the 50px cell was
                             cluttered. The day sheet, on tap, shows everything. */}
                          {!wide &&
                            (() => {
                              const events = list.filter((o) => !isSourceOccurrence(o));
                              const routine = list.filter((o) => isSourceOccurrence(o));
                              return (
                                <>
                                  {events.slice(0, maxChips).map((o) => (
                                    <span
                                      key={o.source_key + o.date}
                                      className="eut-cal-chip"
                                      data-kind={o.event_kind ?? "event"}
                                      data-done={(doneKeys?.has(o.source_key) ?? false) ? "1" : "0"}
                                      aria-hidden="true"
                                      style={{ "--cal-col": eventColor(o.source_id) } as CSSProperties}
                                    >
                                      <span className="eut-cal-chip-dot" />
                                      <span className="eut-cal-chip-title">{o.title}</span>
                                    </span>
                                  ))}
                                  {events.length > maxChips && (
                                    <span className="eut-cal-more" aria-hidden="true">
                                      {t("calendar.moreCount", { count: events.length - maxChips })}
                                    </span>
                                  )}
                                  {routine.length > 0 && (
                                    <span className="eut-cal-routine" aria-hidden="true">
                                      {routine.slice(0, 4).map((o) => (
                                        <span
                                          key={o.source_key + o.date}
                                          style={{ background: eventColor(o.source_id) }}
                                        />
                                      ))}
                                    </span>
                                  )}
                                </>
                              );
                            })()}
                          {wide &&
                            list.slice(0, maxChips).map((o) => {
                              const done = doneKeys?.has(o.source_key) ?? false;
                              return (
                                <button
                                  type="button"
                                  key={o.source_key + o.date}
                                  className="eut-cal-chip"
                                  data-kind={o.event_kind ?? "event"}
                                  data-done={done ? "1" : "0"}
                                  data-modified={o.modified ? "1" : "0"}
                                  style={{ "--cal-col": eventColor(o.source_id) } as CSSProperties}
                                  aria-label={chipLabel(o, done)}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelected(iso);
                                    openDetails(o, e.currentTarget);
                                  }}
                                >
                                  <span className="eut-cal-chip-dot" aria-hidden="true" />
                                  {wide && !o.all_day && occurrenceViewStart(o) && (
                                    <span className="eut-cal-chip-time">
                                      {formatClock(occurrenceViewStart(o)!, i18n.language, temporal)}
                                    </span>
                                  )}
                                  <span className="eut-cal-chip-title">{o.title}</span>
                                </button>
                              );
                            })}
                          {wide && list.length > maxChips && (
                            <button
                              type="button"
                              className="eut-cal-more"
                              onClick={(e) => {
                                e.stopPropagation();
                                openDay(iso, e.currentTarget);
                              }}
                            >
                              {t("calendar.moreCount", { count: list.length - maxChips })}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {!wide && view !== "month" && (
        <button type="button" className="eut-cal-fab" onClick={() => setDialog({ mode: "create", date: selected })}>
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          {t("calendar.newEvent")}
        </button>
      )}

      {!wide && panelOpen && (
        <CalendarOverlay title={t("calendar.panel.title")} onClose={() => setPanelOpen(false)} sheet>
          {panel}
        </CalendarOverlay>
      )}

      {/* Temporary day query: sheet on mobile, window on wide screens. */}
      {showDayPanel && (
        <CalendarOverlay title={fmtDay(fromIso(selected))} onClose={() => setDayOpen(false)} sheet={!wide}>
          <section className="eut-cal-daypopup">
            <p className="eut-cal-dp-count">{eventsPhrase(selectedList.length)}</p>
            {selectedList.length > 0 && (
              <div className="eut-cal-card eut-cal-rows">
                {selectedList.map((o) => occurrenceRow(o, () => openDetails(o)))}
              </div>
            )}
            <div className="eut-cal-dp-foot">
              <button
                type="button"
                className="eut-cal-new"
                onClick={() => {
                  setDayOpen(false);
                  setDialog({ mode: "create", date: selected });
                }}
              >
                {t("calendar.newEvent")}
              </button>
              <button
                type="button"
                className="eut-cal-pill"
                onClick={() => {
                  setDayOpen(false);
                  pickView("day");
                }}
              >
                {t("calendar.openDay")}
              </button>
            </div>
          </section>
        </CalendarOverlay>
      )}

      {details && (
        <EventDetails
          occ={details}
          calendarName={calendarById.get(details.source_id)?.title}
          calendarColor={eventColor(details.source_id)}
          sheet={!wide}
          onClose={() => setDetails(null)}
          readOnly={subscribedIds.has(details.source_id)}
          onEdit={
            subscribedIds.has(details.source_id)
              ? undefined
              : () => {
                  setDialog({ mode: "edit", occ: details });
                  setDetails(null);
                  setDayOpen(false);
                }
          }
        />
      )}
      {dialog && (
        <EventDialog
          sourceId={dialog.mode === "edit" ? dialog.occ.source_id : eventSourceId}
          calendars={calendarSources ? writableCalendars : undefined}
          shared={!!calendarById.get(dialog.mode === "edit" ? dialog.occ.source_id : eventSourceId)?.shared_role}
          state={dialog}
          returnFocus={dialog.mode === "edit" ? detailsTrigger.current : undefined}
          onClose={() => setDialog(null)}
        />
      )}
      {transferOpen && (
        <CalendarTransferDialog
          sourceId={eventSourceId}
          calendars={calendarSources ? writableCalendars : undefined}
          occurrences={occurrencesInRange(occurrences ?? [], rangeFrom, rangeTo)}
          rangeFrom={rangeFrom}
          rangeTo={rangeTo}
          onOpenGoogle={() => {
            setTransferOpen(false);
            setGoogleOpen(true);
          }}
          onClose={() => setTransferOpen(false)}
        />
      )}
      {googleOpen && (
        <GoogleCalendarDialog
          sourceId={googleSourceId ?? eventSourceId}
          calendars={calendarSources ? calendars : undefined}
          connectionResult={googleResult}
          onClose={() => setGoogleOpen(false)}
        />
      )}
      {managerOpen && calendarSources && (
        <CalendarManagerDialog
          sources={calendars.filter((calendar) => calendar.shared_role !== "member")}
          googleSourceId={googleSourceId}
          onClose={() => setManagerOpen(false)}
        />
      )}
    </div>
  );
}

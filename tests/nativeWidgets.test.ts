import { expect, it } from "vitest";
import type { AgendaOccurrence, Source, SourceItem } from "../shared/types";
import { buildWidgetSnapshot, widgetDestination, WIDGET_LABELS, type WidgetPalette } from "../src/lib/nativeWidgets";
import { DEFAULT_NOTIFY_PREFS } from "../src/lib/nativeNotifyPrefs";

type S = Source & { items: SourceItem[] };
const rhythm = (patch: Partial<Source> = {}): S => ({
  id: "r",
  user_id: "a",
  type: "rhythm",
  title: "Ritmo",
  icon: null,
  color: null,
  config: {},
  position: 0,
  hidden: false,
  category_ids: [],
  scenario_id: null,
  ...patch,
  items: [
    {
      id: "i",
      source_id: "r",
      user_id: "a",
      title: "Caminhar",
      kind: "slot",
      payload: { dow: [1, 3] },
      position: 0,
      hidden: false,
    },
  ],
});
const tasks = (patch: Partial<Source> = {}): S => ({
  id: "t",
  user_id: "a",
  type: "tasks",
  title: "Tarefas",
  icon: null,
  color: null,
  config: {},
  position: 1,
  hidden: false,
  category_ids: [],
  scenario_id: null,
  ...patch,
  items: [
    {
      id: "k",
      source_id: "t",
      user_id: "a",
      title: "Pagar conta",
      kind: "task",
      payload: { date: "2026-09-28" },
      position: 0,
      hidden: false,
    },
  ],
});
const calendar: S = {
  id: "c",
  user_id: "a",
  type: "calendar",
  title: "Agenda",
  icon: null,
  color: null,
  config: {},
  position: 2,
  hidden: false,
  category_ids: [],
  scenario_id: null,
  items: [],
};
const occurrence = (patch: Partial<AgendaOccurrence>): AgendaOccurrence => ({
  event_id: "e",
  series_id: "e",
  source_id: "c",
  date: "2026-09-28",
  title: "Consulta",
  location: null,
  task_source_id: null,
  start_time: "10:00",
  end_time: "11:00",
  time_zone: null,
  all_day: false,
  tone: null,
  modified: false,
  source_key: "c|2026-09-28|e",
  recurrence: null,
  remind_days: null,
  ...patch,
});
const palette = {} as WidgetPalette;
const monday = new Date(2026, 8, 28, 12);
const input = (patch: Partial<Parameters<typeof buildWidgetSnapshot>[0]> = {}) => ({
  account: "a",
  sources: [rhythm(), tasks(), calendar],
  doneKeys: new Set<string>(),
  occurrences: [] as AgendaOccurrence[],
  date: monday,
  now: monday,
  weekStart: 1,
  scenarioId: null,
  hideProgress: false,
  locale: "pt",
  theme: { light: palette, dark: palette, mode: "system" as const },
  labels: Object.fromEntries(WIDGET_LABELS.map((k) => [k, k])) as Record<(typeof WIDGET_LABELS)[number], string>,
  ...patch,
});

it("covers two weeks from the account's week start so the widget can roll over at midnight", () => {
  const result = buildWidgetSnapshot(input());
  expect(result.rhythm!.days.map((d) => d.date)).toEqual([
    "2026-09-28",
    "2026-09-29",
    "2026-09-30",
    "2026-10-01",
    "2026-10-02",
    "2026-10-03",
    "2026-10-04",
    "2026-10-05",
    "2026-10-06",
    "2026-10-07",
    "2026-10-08",
    "2026-10-09",
    "2026-10-10",
    "2026-10-11",
  ]);
  expect(result.rhythm!.days.map((d) => d.items.length)).toEqual([1, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0]);
  const sunday = buildWidgetSnapshot(input({ weekStart: 0, date: new Date(2026, 8, 30, 12) }));
  expect(sunday.rhythm!.days[0]!.date).toBe("2026-09-27");
  expect(sunday.weekStart).toBe(0);
});

it("carries the completion keys and done state the app shows, per occurrence", () => {
  const first = buildWidgetSnapshot(input());
  const key = first.rhythm!.days[0]!.items[0]!.key;
  const result = buildWidgetSnapshot(input({ doneKeys: new Set([key]) }));
  expect(result.rhythm!.days[0]!.items[0]).toMatchObject({ key, title: "Caminhar", done: true });
  expect(result.rhythm!.days[7]!.items[0]!.key).not.toBe(key);
  expect(result.rhythm!.days[7]!.items[0]!.done).toBe(false);
});

it("keeps a cached account credit tied to the day it was earned", () => {
  const accountStreak = { current: 4, today: "2026-09-28", todayCredited: true, hidden: false };
  expect(buildWidgetSnapshot(input({ accountStreak })).accountCredited).toBe(true);
  const tomorrow = new Date(2026, 8, 29, 12);
  expect(buildWidgetSnapshot(input({ accountStreak, date: tomorrow, now: tomorrow }))).toMatchObject({
    day: "2026-09-29",
    accountStreak: 4,
    accountCredited: false,
  });
});

it("excludes hidden, archived and other-routine sources; hide_today only leaves the Today widget", () => {
  expect(buildWidgetSnapshot(input({ sources: [rhythm({ hidden: true })] })).rhythm).toBeNull();
  expect(buildWidgetSnapshot(input({ sources: [rhythm({ archived_at: "2026-09-01" })] })).rhythm).toBeNull();
  expect(buildWidgetSnapshot(input({ sources: [rhythm({ scenario_id: "other" })] })).rhythm).toBeNull();
  const hidden = buildWidgetSnapshot(input({ sources: [rhythm({ hide_today: true }), tasks({ hide_today: true })] }));
  expect(hidden.rhythm!.inToday).toBe(false);
  expect(hidden.rhythm!.days[0]!.items).toHaveLength(1);
  expect(hidden.tasks.items).toEqual([]);
});

it("keeps events of the visible calendars across the month grid and two weeks ahead, in the viewer's zone", () => {
  // 2026-09-28 with weeks on Monday: the September grid starts on 2026-08-31 and ends on 2026-10-11.
  const result = buildWidgetSnapshot(
    input({
      occurrences: [
        occurrence({ source_key: "late", start_time: "18:00", end_time: null }),
        occurrence({ source_key: "early", start_time: "08:00", viewer_start_time: "07:00" }),
        occurrence({ source_key: "allday", all_day: true, start_time: null, end_time: null }),
        occurrence({
          source_key: "moved",
          date: "2026-09-27",
          viewer_date: "2026-09-28",
          start_time: "23:30",
          viewer_start_time: "09:30",
        }),
        occurrence({ source_key: "past", date: "2026-09-27" }),
        occurrence({ source_key: "grid-start", date: "2026-08-31" }),
        occurrence({ source_key: "before-grid", date: "2026-08-30" }),
        occurrence({ source_key: "grid-end", date: "2026-10-11" }),
        occurrence({ source_key: "after-grid", date: "2026-10-12" }),
        occurrence({ source_key: "other-calendar", source_id: "x" }),
      ],
    }),
  );
  expect(result.events.map((e) => e.key)).toEqual([
    "grid-start",
    "past",
    "allday",
    "early",
    "moved",
    "late",
    "grid-end",
  ]);
  expect(result.events[3]).toMatchObject({ start: "07:00", end: "11:00" });
  expect(result.events[2]).toMatchObject({ start: null, end: null, allDay: true });
});

it("separates today's task list from dated tasks of the next two weeks", () => {
  const board: S = {
    ...tasks(),
    items: [
      {
        id: "undated",
        source_id: "t",
        user_id: "a",
        title: "Sem data",
        kind: "task",
        payload: {},
        position: 0,
        hidden: false,
      },
      {
        id: "late",
        source_id: "t",
        user_id: "a",
        title: "Atrasada",
        kind: "task",
        payload: { date: "2026-09-20" },
        position: 1,
        hidden: false,
      },
      {
        id: "soon",
        source_id: "t",
        user_id: "a",
        title: "Quinta",
        kind: "task",
        payload: { date: "2026-10-01" },
        position: 2,
        hidden: false,
      },
      {
        id: "far",
        source_id: "t",
        user_id: "a",
        title: "Longe",
        kind: "task",
        payload: { date: "2026-10-20" },
        position: 3,
        hidden: false,
      },
    ],
  };
  const result = buildWidgetSnapshot(input({ sources: [board] }));
  expect(result.tasks.items.map((t) => [t.title, t.date])).toEqual([
    ["Atrasada", "2026-09-20"],
    ["Sem data", null],
  ]);
  expect(result.tasks.upcoming.map((t) => [t.title, t.date])).toEqual([["Quinta", "2026-10-01"]]);
});

it("reminds a task at its time only on its own day, and each occurrence of a series on its day", () => {
  const board: S = {
    ...tasks(),
    items: [
      {
        id: "today",
        source_id: "t",
        user_id: "a",
        title: "Médico",
        kind: "task",
        payload: { date: "2026-09-28", time: "14:30" },
        position: 0,
        hidden: false,
      },
      {
        id: "late",
        source_id: "t",
        user_id: "a",
        title: "Ontem",
        kind: "task",
        payload: { date: "2026-09-27", time: "09:00" },
        position: 1,
        hidden: false,
      },
      {
        id: "soon",
        source_id: "t",
        user_id: "a",
        title: "Quinta",
        kind: "task",
        payload: { date: "2026-10-01", time: "08:15" },
        position: 2,
        hidden: false,
      },
      {
        id: "bad",
        source_id: "t",
        user_id: "a",
        title: "Lixo",
        kind: "task",
        payload: { date: "2026-09-28", time: "25:00" },
        position: 3,
        hidden: false,
      },
      {
        id: "daily",
        source_id: "t",
        user_id: "a",
        title: "Remédio",
        kind: "task",
        payload: { date: "2026-09-01", time: "20:00", recurrence: { frequency: "daily", interval: 1 } },
        position: 4,
        hidden: false,
      },
    ],
  };
  const result = buildWidgetSnapshot(input({ sources: [board] }));
  expect(Object.fromEntries(result.tasks.items.map((t) => [t.title, t.remind]))).toEqual({
    Médico: "14:30",
    Ontem: null,
    Lixo: null,
    Remédio: "20:00",
  });
  expect(result.tasks.upcoming.find((t) => t.title === "Quinta")).toMatchObject({
    date: "2026-10-01",
    remind: "08:15",
  });
  expect(result.tasks.upcoming.filter((t) => t.title === "Remédio").map((t) => t.remind)).toEqual(
    Array(14).fill("20:00"),
  );
});

it("dates the task list to the day it was built, so the widget never shows yesterday's list as today", () => {
  const result = buildWidgetSnapshot(input());
  expect(result.day).toBe("2026-09-28");
  expect(result.tasks.date).toBe("2026-09-28");
});

it("only opens the widget destinations and source pages by a plain id, never arbitrary navigation", () => {
  expect(widgetDestination("com.eutimea.app://widget/today")).toEqual({ to: "/" });
  expect(widgetDestination("com.eutimea.app://widget/rhythm")).toEqual({ to: "/rhythm" });
  expect(widgetDestination("com.eutimea.app://widget/tasks")).toEqual({ to: "/tasks" });
  expect(widgetDestination("com.eutimea.app://widget/calendar")).toEqual({ to: "/calendar" });
  expect(widgetDestination("com.eutimea.app://widget/now")).toEqual({ to: "/now" });
  expect(widgetDestination("com.eutimea.app://widget/source/abc_12-3")).toEqual({
    to: "/source/$sourceId",
    sourceId: "abc_12-3",
  });
  for (const url of [
    "https://evil.test/widget/today",
    "com.eutimea.app://auth/today",
    "com.eutimea.app://widget/settings",
    "com.eutimea.app://widget/today?redirect=https://evil.test",
    "com.eutimea.app://widget/constructor",
    "invalid",
    "com.eutimea.app://widget/source/../settings",
    "com.eutimea.app://widget/source/a%2Fb",
    "com.eutimea.app://widget/source/",
  ])
    expect(widgetDestination(url)).toBeNull();
});

it("leaves workout out (its widgets are not back) and carries the shopping cart and the Agora pool", () => {
  const workout: S = {
    id: "w",
    user_id: "a",
    type: "workout",
    title: "Treino",
    icon: null,
    color: "var(--cat-2)",
    config: { mode: "fixed" },
    position: 3,
    hidden: false,
    category_ids: [],
    scenario_id: null,
    items: [
      {
        id: "s",
        source_id: "w",
        user_id: "a",
        title: "Inferiores",
        kind: "session",
        position: 0,
        hidden: false,
        payload: {
          dow: [1],
          entries: [
            { id: "x", name: "Agachamento", sets: 3, load: 60, unit: "kg", repMin: 10, repMax: 10, restSec: 90 },
          ],
        },
      },
    ],
  };
  const shop: S = {
    id: "m",
    user_id: "a",
    type: "shopping",
    title: "Mercado",
    icon: null,
    color: null,
    config: {},
    position: 4,
    hidden: false,
    category_ids: [],
    scenario_id: null,
    items: [
      {
        id: "i",
        source_id: "m",
        user_id: "a",
        title: "Feijão",
        kind: "item",
        payload: { preco: 7.5, qtde: 2 },
        position: 0,
        hidden: false,
      },
    ],
  };
  const pool: S = {
    id: "p",
    user_id: "a",
    type: "picker",
    title: "Coisas boas",
    icon: null,
    color: null,
    config: {},
    position: 5,
    hidden: false,
    category_ids: [],
    scenario_id: null,
    items: [
      {
        id: "a1",
        source_id: "p",
        user_id: "a",
        title: "Regar as plantas",
        kind: "activity",
        payload: {},
        position: 0,
        hidden: false,
      },
    ],
  };
  const doneKeys = new Set(["w|2026-09-28|s:x:s0", "w|2026-09-21|s", "m|i|i"]);
  const result = buildWidgetSnapshot(input({ sources: [rhythm(), workout, shop, pool], doneKeys, currency: "EUR" }));
  // Workout left in the 2026-11 redesign (shared/retiredTools.ts): the data stays, the widget does not show it.
  expect(result.workout).toBeNull();
  expect(result.shopping).toMatchObject({
    currency: "EUR",
    items: [{ key: "m|i|i", title: "Feijão", qty: 2, price: 7.5, done: true }],
  });
  expect(result.picker).toEqual({ title: "Coisas boas", items: [{ id: "a1", title: "Regar as plantas" }] });
});

it("counts recent study work left behind in the day summary", () => {
  const board: S = {
    ...tasks(),
    items: [
      {
        id: "late",
        source_id: "t",
        user_id: "a",
        title: "Atrasada",
        kind: "task",
        payload: { date: "2026-09-20" },
        position: 0,
        hidden: false,
      },
    ],
  };
  const study: S = {
    id: "p",
    user_id: "a",
    type: "planner",
    title: "Estudos",
    icon: null,
    color: null,
    config: {},
    position: 3,
    hidden: false,
    category_ids: [],
    scenario_id: null,
    items: [
      {
        id: "a1",
        source_id: "p",
        user_id: "a",
        title: "Lista 1",
        kind: "task",
        payload: { date: "2026-09-25" },
        position: 0,
        hidden: false,
      },
      {
        id: "a2",
        source_id: "p",
        user_id: "a",
        title: "Lista 2",
        kind: "task",
        payload: { date: "2026-09-26" },
        position: 1,
        hidden: false,
      },
    ],
  };
  // An overdue task already appears in its own list; only Studies activities go into the count.
  expect(buildWidgetSnapshot(input({ sources: [board] })).behind).toBe(0);
  expect(buildWidgetSnapshot(input({ sources: [board, study] })).behind).toBe(2);
});

it("reminds of practices from every visible rhythm, not only the one the widgets draw", () => {
  const second = rhythm({ id: "r2", title: "Estudo", position: 3 });
  second.items = [
    {
      id: "j",
      source_id: "r2",
      user_id: "a",
      title: "Revisar",
      kind: "slot",
      payload: { dow: [1], remind: "07:30" },
      position: 0,
      hidden: false,
    },
  ];
  const result = buildWidgetSnapshot(input({ sources: [rhythm(), tasks(), calendar, second] }));
  expect(result.rhythm!.sourceId).toBe("r");
  expect(result.rhythmReminders!.map((r) => [r.date, r.remind, r.title])).toEqual([
    ["2026-09-28", "07:30", "Revisar"],
    ["2026-10-05", "07:30", "Revisar"],
  ]);
  expect(buildWidgetSnapshot(input({ sources: [rhythm(), { ...second, hidden: true }] })).rhythmReminders).toEqual([]);
});

it("announces an exam on its eve at 19h", () => {
  const planner: S = {
    id: "p",
    user_id: "a",
    type: "planner",
    title: "Estudos",
    icon: null,
    color: null,
    config: {},
    position: 4,
    hidden: false,
    category_ids: [],
    scenario_id: null,
    items: [
      {
        id: "x",
        source_id: "p",
        user_id: "a",
        title: "Prova de cálculo",
        kind: "study",
        payload: { date: "2026-09-30", exam: true },
        position: 0,
        hidden: false,
      },
    ],
  };
  expect(
    buildWidgetSnapshot(input({ sources: [rhythm(), planner], notify: { ...DEFAULT_NOTIFY_PREFS, study: true } }))
      .notices,
  ).toMatchObject([{ key: "exam-eve:x:2026-09-30", date: "2026-09-29", at: "19:00", title: "Prova de cálculo" }]);
});

it("leaves out notices the person muted (#73)", () => {
  const bill = {
    key: "bill:sub1:2026-09-30",
    date: "2026-09-30",
    at: "09:00",
    title: "Luz",
    body: "R$ 10",
    path: "finance",
  };
  const muted = buildWidgetSnapshot(input({ sources: [rhythm()], notices: [bill], mutes: new Set(["bill:sub1"]) }));
  expect(muted.notices).toEqual([]);
  expect(buildWidgetSnapshot(input({ sources: [rhythm()], notices: [bill] })).notices!.map((n) => n.key)).toEqual([
    "bill:sub1:2026-09-30",
  ]);
});

it("tells the device which calendars and range it may refresh in the background, and the account streak", () => {
  const hiddenCalendar = { ...calendar, id: "c2", hidden: true };
  const result = buildWidgetSnapshot(
    input({
      sources: [calendar, hiddenCalendar],
      accountStreak: { current: 4, today: "2026-09-28", todayCredited: false, hidden: false },
    }),
  );
  expect(result.eventSources).toEqual(["c"]);
  expect(result.eventRange?.from <= result.eventRange!.to).toBe(true);
  expect(result).toMatchObject({ accountStreak: 4, accountCredited: false });
  expect(
    buildWidgetSnapshot(
      input({ accountStreak: { current: 4, today: "2026-09-28", todayCredited: true, hidden: true } }),
    ),
  ).toMatchObject({ accountStreak: 0, accountCredited: true });
});

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "./auth";
import { useSources } from "./sources";
import { useAccountStreak, useDoneKeys, useRhythmStreak, useToggleCompletion } from "./completion";
import { useActiveScenario } from "./scenarios";
import { isoDayInTimeZone, useToday } from "./useToday";
import { accountTimeZoneOf } from "./accountTimeZone";
import { useCalendarAgenda } from "./agenda";
import { calendarSourcesForToday } from "./calendarSources";
import { detectBrowserTimeZone } from "./region";
import { useWeekStart } from "@/features/calendar/useWeekStart";
import { MODE_KEY } from "@/theme/applyTheme";
import { getNotifyPrefs, migrateNotifyPrefs, NOTIFY_PREFS_CHANGED } from "./nativeNotifyPrefs";
import { refreshNativeNotificationState } from "./nativeNotificationsBridge";
import { noticesFor, useNotices } from "./nativeNotices";
import { useNotificationMutes } from "./notificationMutes";
import {
  WIDGET_LABELS,
  buildWidgetSnapshot,
  widgetDestination,
  widgetEventRange,
  widgetRhythmSource,
  type WidgetDestination,
  type WidgetLabel,
  type WidgetPalette,
  type WidgetSnapshot,
} from "./nativeWidgets";
import {
  acknowledgeWidgetCompletions,
  beginWidgetSession,
  pendingWidgetCompletions,
  publishWidgetSnapshot,
} from "./nativeWidgetPlugin";

/** "#AARRGGBB" from any color the browser can compute. Unknown values fall back. */
function androidColor(value: string, fallback: string): string {
  const probe = document.createElement("span");
  probe.style.color = fallback;
  probe.style.color = value.trim();
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const match = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(computed);
  if (!match) return fallback;
  const alpha = match[4] === undefined ? 1 : match[4].endsWith("%") ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
  const hex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${hex(alpha * 255)}${hex(+match[1]!)}${hex(+match[2]!)}${hex(+match[3]!)}`;
}

/** Reads the real theme tokens for one mode, without touching the page that is on screen. */
function readPalette(theme: string, mode: "light" | "dark"): WidgetPalette {
  const host = document.createElement("div");
  host.dataset.theme = theme;
  host.dataset.mode = mode;
  host.style.display = "none";
  document.body.appendChild(host);
  const style = getComputedStyle(host);
  const token = (name: string, fallback: string) => androidColor(style.getPropertyValue(name) || fallback, fallback);
  const dark = mode === "dark";
  const text = token("--text", dark ? "#E2E2E2" : "#1C1A16");
  const palette: WidgetPalette = {
    bg: token("--bg-1", dark ? "#1D1D1D" : "#F6F3EB"),
    surface: token("--surface-solid", dark ? "#222222" : "#FFFDF8"),
    text,
    muted: token("--text-muted", dark ? "#B8B8B8" : "#5E584E"),
    accent: token("--accent", text),
    onAccent: token("--on-accent", dark ? "#141414" : "#FFFDF8"),
    border: token("--border", dark ? "rgba(255,255,255,.12)" : "rgba(60,45,20,.13)"),
    divider: token("--divider", dark ? "rgba(255,255,255,.07)" : "rgba(60,45,20,.08)"),
    textBright: token("--text-bright", text),
    bg2: token("--bg-2", dark ? "#262626" : "#E8E3D7"),
    materialBorder: token("--material-border", dark ? "rgba(255,255,255,.14)" : "rgba(60,45,20,.13)"),
    // Buttons fall back to --border when a theme has no --control-border (buttons.css).
    controlBorder: token(style.getPropertyValue("--control-border").trim() ? "--control-border" : "--border", text),
    cats: [1, 2, 3, 4, 5, 6, 7].map((n) => token(`--cat-${n}`, text)),
    tones: {
      tranquilo: token("--tone-tranquilo", text),
      foco: token("--tone-foco", text),
      leve: token("--tone-leve", text),
      livre: token("--tone-livre", text),
      urgente: token("--tone-urgente", text),
    },
  };
  host.remove();
  return palette;
}

/** The theme painted on the page right now. Changes the moment Settings (or the access guard)
 *  applies another theme, so the widgets are republished at once, not on the next data change. */
function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-mode"] });
  return () => observer.disconnect();
}
const paintedTheme = () =>
  `${document.documentElement.dataset.theme ?? "tinta"}|${document.documentElement.dataset.mode ?? ""}`;

/** The person's choice (light, dark or automatic), as applyTheme stores it; the account is the fallback. */
function chosenMode(fallback: string | null | undefined): WidgetSnapshot["theme"]["mode"] {
  let mode: string | null | undefined = fallback;
  try {
    mode = localStorage.getItem(MODE_KEY) ?? fallback;
  } catch {
    /* storage blocked: keep the account's */
  }
  return mode === "light" || mode === "dark" ? mode : "system";
}

/** Whether the theme sets the rhythm period labels in the reading face (Tinta) or the body face. */
function rhythmLabelFace(theme: string): "serif" | "sans" {
  const host = document.createElement("div");
  host.dataset.theme = theme;
  host.style.display = "none";
  const label = document.createElement("span");
  label.className = "eut-rhythm-v2-label";
  host.appendChild(label);
  document.body.appendChild(host);
  const family = getComputedStyle(label).fontFamily;
  host.remove();
  return /literata/i.test(family) ? "serif" : "sans";
}

function AccountWidgets({ onOpen }: { onOpen: (to: WidgetDestination) => void }) {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const sources = useSources();
  const done = useDoneKeys("");
  const toggle = useToggleCompletion("");
  const date = useToday();
  const scenarioId = useActiveScenario();
  const calendarIds = useMemo(() => calendarSourcesForToday(sources.data ?? []).map((s) => s.id), [sources.data]);
  const weekStart = useWeekStart();
  const range = widgetEventRange(date, weekStart);
  const rhythmId = sources.data ? (widgetRhythmSource(sources.data, scenarioId)?.id ?? null) : null;
  const streak = useRhythmStreak(rhythmId);
  const accountStreak = useAccountStreak(!!user);
  const agenda = useCalendarAgenda(calendarIds, range.from, range.to, detectBrowserTimeZone());
  const theme = useSyncExternalStore(subscribeTheme, paintedTheme, () => "tinta");
  const notices = useNotices();
  const draining = useRef(false);
  const lastPublished = useRef<string | null>(null);
  // Republish when the notification choices change in Settings.
  const [prefsVersion, setPrefsVersion] = useState(0);
  useEffect(() => {
    const bump = () => setPrefsVersion((v) => v + 1);
    window.addEventListener(NOTIFY_PREFS_CHANGED, bump);
    return () => window.removeEventListener(NOTIFY_PREFS_CHANGED, bump);
  }, []);

  useEffect(() => {
    if (user?.id) beginWidgetSession(user.id);
  }, [user?.id]);

  // Checks made on the widget while offline (or before the server answered) go through the same
  // completion path as a tap in the app, then leave the native queue.
  useEffect(() => {
    if (!user?.id || !done.data) return;
    const account = user.id;
    const drain = async () => {
      if (draining.current) return;
      draining.current = true;
      try {
        const items = await pendingWidgetCompletions(account);
        const applied = [];
        for (const item of items) {
          try {
            await toggle.mutateAsync({ source_key: item.key, done: item.done });
            applied.push(item);
          } catch {
            /* stays queued; the widget worker or the next resume retries */
          }
        }
        await acknowledgeWidgetCompletions(account, applied);
      } finally {
        draining.current = false;
      }
    };
    void drain().catch(() => {});
    window.addEventListener("focus", drain);
    return () => window.removeEventListener("focus", drain);
    // `toggle` changes identity every render; the drain only needs the current account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, !!done.data]);

  // Once per account and device: whoever already has the permission keeps receiving what they received (#73).
  useEffect(() => {
    if (!user) return;
    void refreshNativeNotificationState()
      .then((state) => migrateNotifyPrefs(user.id, state.permission === "granted"))
      .catch(() => {});
  }, [user?.id]);

  const mutes = useNotificationMutes();
  useEffect(() => {
    if (!user || !sources.data || !done.data || sources.isError) return;
    const labels = Object.fromEntries(WIDGET_LABELS.map((key) => [key, t(`widgets.${key}`)])) as Record<
      WidgetLabel,
      string
    >;
    const themeId = theme.split("|")[0]!;
    const snapshot: WidgetSnapshot = buildWidgetSnapshot({
      account: user.id,
      sources: sources.data,
      doneKeys: done.data,
      occurrences: agenda.data ?? [],
      date,
      now: new Date(),
      weekStart,
      scenarioId,
      hideProgress: user.rhythm_progress_hidden,
      currency: user.currency,
      notify: getNotifyPrefs(user.id),
      notices: noticesFor(notices, user.id, getNotifyPrefs(user.id)),
      mutes: mutes.data,
      streak:
        rhythmId && streak.data
          ? {
              sourceId: rhythmId,
              current: streak.data.current,
              best: streak.data.best,
              hidden: streak.data.progress_hidden,
            }
          : null,
      accountStreak: accountStreak.data
        ? {
            current: accountStreak.data.current,
            today:
              accountStreak.data.today ??
              isoDayInTimeZone(new Date(accountStreak.dataUpdatedAt), accountTimeZoneOf(user)),
            todayCredited: accountStreak.data.today_credited,
            hidden: accountStreak.data.progress_hidden,
          }
        : null,
      locale: i18n.language,
      theme: {
        light: readPalette(themeId, "light"),
        dark: readPalette(themeId, "dark"),
        mode: chosenMode(user.color_mode),
        rhythmLabel: rhythmLabelFace(themeId),
      },
      labels,
    });
    // useDoneKeys returns a new Set on each render with local replicas: without this comparison the snapshot was
    // republished dozens of times per second, and each time the device rescheduled all alarms and redrew the
    // widgets. Only publishes when the content changes.
    const { updatedAt: _ignored, ...content } = snapshot;
    const signature = JSON.stringify(content);
    if (signature === lastPublished.current) return;
    lastPublished.current = signature;
    void publishWidgetSnapshot(snapshot).catch(() => {
      lastPublished.current = null;
    });
  }, [
    user,
    sources.data,
    sources.isError,
    done.data,
    agenda.data,
    streak.data,
    accountStreak.data,
    accountStreak.dataUpdatedAt,
    rhythmId,
    date,
    scenarioId,
    theme,
    t,
    i18n.language,
    prefsVersion,
    notices,
    weekStart,
    mutes.data,
  ]);

  useEffect(() => {
    let remove: (() => void) | undefined;
    let alive = true;
    void (async () => {
      const { App } = await import("@capacitor/app");
      const handle = ({ url }: { url: string }) => {
        const to = widgetDestination(url);
        if (to) onOpen(to);
      };
      const listener = await App.addListener("appUrlOpen", handle);
      if (!alive) {
        void listener.remove();
        return;
      }
      remove = () => void listener.remove();
      const launch = await App.getLaunchUrl();
      if (launch) handle(launch);
    })().catch(() => {});
    return () => {
      alive = false;
      remove?.();
    };
  }, [onOpen]);

  return null;
}

export function NativeWidgetsBridge({ onOpen }: { onOpen: (to: WidgetDestination) => void }) {
  return Capacitor.isNativePlatform() ? <AccountWidgets onOpen={onOpen} /> : null;
}

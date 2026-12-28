// src/features/calendar/CalendarPage.tsx: /calendar route. Finds or creates the first calendar and hands its own
// collection to the aggregating grid. Creating on demand avoids the initial dead click.

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSources, useCreateSource, SOURCE_COLORS } from "@/lib/sources";
import { useCalendarAgenda } from "@/lib/agenda";
import { useToday } from "@/lib/useToday";
import { isoDate } from "@shared/occurrence";
import { SharePanel } from "@/features/source/SharePanel";
import { CalendarView, loadView, viewDays } from "./CalendarView";
import { useWeekStart } from "./useWeekStart";
import { calendarSourcesForAgenda } from "@/lib/calendarSources";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import styles from "./calendar.module.css";
import { previousDate } from "./timeLayout";
import { useAuth } from "@/lib/auth";
import { stableRequestId } from "@/lib/stableRequest";

export function CalendarPage() {
  const { t } = useTranslation();
  const sources = useSources({ refetchOnMount: "always" });
  const createSource = useCreateSource();
  const creating = useRef(false);
  const [preparationFailed, setPreparationFailed] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const { data: user } = useAuth();

  // The grid is only born after /sources responds, and before this the agenda fetch waited for it to know which
  // calendars to request: a whole request queued in the critical path (~420ms measured from Brazil, with the D1
  // primary in Newark). Now the PAGE requests the same range the grid will request, at the same instant /sources
  // goes out: the scope is "my calendars", which the server resolves by itself. When the grid mounts, the response
  // is already in the cache under the same key. Guessing wrong (week starting off the language default) costs one
  // extra request, never wrong data: the grid still rules the range.
  const hoje = useToday();
  const weekStart = useWeekStart();
  const faixa = useMemo(() => {
    const dias = viewDays(loadView(), hoje, isoDate(hoje), weekStart);
    return { de: previousDate(isoDate(dias[0]!)), ate: isoDate(dias[dias.length - 1]!) };
  }, [weekStart, hoje]);
  useCalendarAgenda([], faixa.de, faixa.ate, useAccountTimeZone());

  // The Calendar is the place for ALL accessible calendars. A shared calendar does not replace your own, but it
  // also cannot disappear from here after promising "On Today".
  const calendars = calendarSourcesForAgenda(sources.data ?? []);
  const ownCalendar = calendars.find((source) => source.shared_role !== "member") ?? null;
  const calSource = ownCalendar ?? calendars[0] ?? null;

  // Only the server proves the account has no calendar: a local replica still opening or a stored cache say "none"
  // before the server responds. We refresh on open even with a recent cache. The automatic attempt and the retry
  // use the same identity per account.
  const remoteConfirmed = sources.isFetchedAfterMount && sources.fetchStatus === "idle" && !sources.isError;
  useEffect(() => {
    if (!user || !remoteConfirmed || ownCalendar || creating.current) return;
    creating.current = true;
    void stableRequestId("default-calendar", user.id)
      .then((request_id) =>
        createSource.mutate(
          // with explicit `color`: without it the source falls to the default by POSITION, and then reordering
          // sources changed the calendar color by itself (besides leaving the picker with nothing selected).
          {
            type: "calendar",
            title: t("calendar.defaultTitle"),
            color: SOURCE_COLORS[0],
            category_ids: [],
            request_id,
          },
        ),
      )
      .catch(() => setPreparationFailed(true));
  }, [user, remoteConfirmed, ownCalendar, createSource, t]);

  if (!calSource) {
    const paused = sources.fetchStatus === "paused" || createSource.isPaused;
    const failed = sources.isError || createSource.isError || preparationFailed || paused;
    const retry = () => {
      creating.current = false;
      setPreparationFailed(false);
      createSource.reset();
      void sources.refetch();
    };
    return (
      <div className={`${styles.page} eut-cal-page`}>
        {failed ? (
          <div className={styles.openError}>
            <p role="alert">{t("calendar.openError")}</p>
            <button
              type="button"
              className="eut-btn-outline"
              disabled={paused || sources.isFetching || createSource.isPending}
              onClick={retry}
            >
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <p className="eut-cal-loading" role="status">
            {t("common.loading")}
          </p>
        )}
      </div>
    );
  }

  // Sharing your own calendar (not one shared with me): the /calendar route does not go through SourcePage. The
  // action is in the calendars panel (2026-11 redesign): at the top of the screen it competed with the month and
  // the views before the person even had one event.
  const shareSource = ownCalendar ?? (calSource.shared_role !== "member" ? calSource : null);

  return (
    <div className={`${styles.page} eut-cal-page`}>
      {shareOpen && shareSource && <SharePanel source={shareSource} onLeave={() => setShareOpen(false)} />}
      <CalendarView
        sourceId={calSource.id}
        calendarSources={calendars}
        onShare={shareSource ? () => setShareOpen((v) => !v) : undefined}
        shareLabel={shareSource?.shared_role ? t("share.members") : t("share.share")}
      />
    </div>
  );
}

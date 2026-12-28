import { useTranslation } from "react-i18next";
import { useEffect, useRef, type CSSProperties } from "react";
import type { AgendaOccurrence } from "@shared/types";
import { isoDate } from "@shared/occurrence";
import { formatCalendarShort, formatClock } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useToday } from "@/lib/useToday";
import { layoutDay, minuteClock } from "./timeLayout";

const HOUR_HEIGHT = 72;
const MINUTE_HEIGHT = HOUR_HEIGHT / 60;

export function CalendarTimeGrid({
  days,
  occurrences,
  color,
  sourceName,
  onEvent,
  onCreate,
}: {
  days: Date[];
  occurrences: AgendaOccurrence[];
  color: (source: string) => string;
  onEvent: (event: AgendaOccurrence, trigger: HTMLButtonElement) => void;
  onCreate?: (date: string, startTime: string, endTime: string) => void;
  sourceName?: (event: AgendaOccurrence) => string | undefined;
}) {
  const { t, i18n } = useTranslation();
  const prefs = useAccountTemporal();
  const todayIso = isoDate(useToday());
  const clock = (minute: number) => formatClock(minuteClock(minute), i18n.language, prefs);
  const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: "short" });
  const scroll = useRef<HTMLDivElement>(null);
  const period = days.map(isoDate).join(",");
  const placements = days.map((day) => layoutDay(occurrences, isoDate(day)));
  // Opens at the first hour with an event; with no events, at 8h. This way 6h and 7h are not left off screen.
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    let earliest = Infinity;
    for (const day of days) {
      for (const row of layoutDay(occurrences, isoDate(day))) earliest = Math.min(earliest, row.start);
    }
    const topMinute = Number.isFinite(earliest) ? Math.max(0, earliest - 30) : 8 * 60;
    el.scrollTop = topMinute * MINUTE_HEIGHT;
  }, [period, days, occurrences]);
  // Up to 3 days the columns share the width (on mobile, "3 days" showed 2 and a half); the week scrolls sideways.
  const columns = placements
    .map((rows) => `minmax(${Math.max(days.length <= 3 ? 0 : 144, ...rows.map((row) => row.columns * 88))}px, 1fr)`)
    .join(" ");
  return (
    <div
      ref={scroll}
      data-combined={!!sourceName}
      style={{ "--cal-hour-height": `${HOUR_HEIGHT}px`, "--cal-grid-height": `${HOUR_HEIGHT * 24}px` } as CSSProperties}
      className="eut-cal-time-scroll"
      tabIndex={0}
      aria-label={t("calendar.gridLabel")}
    >
      <div className="eut-cal-time-grid" style={{ gridTemplateColumns: `var(--cal-hours-w, 4.5rem) ${columns}` }}>
        <div className="eut-cal-time-heading" />
        {days.map((day) => {
          const iso = isoDate(day);
          return (
            <div
              className="eut-cal-time-heading"
              key={iso}
              data-today={iso === todayIso ? "1" : "0"}
              aria-label={formatCalendarShort(day, i18n.language, prefs)}
              role="columnheader"
            >
              <small>{weekday.format(day)}</small>
              <b>{day.getDate()}</b>
            </div>
          );
        })}
        <div className="eut-cal-all-label">{t("calendar.allDay")}</div>
        {days.map((day) => (
          <div className="eut-cal-all-events" key={isoDate(day)}>
            {occurrences
              .filter(
                (o) =>
                  (o.viewer_date ?? o.date) === isoDate(day) && (o.all_day || !(o.viewer_start_time ?? o.start_time)),
              )
              .map((o) => (
                <button
                  key={o.source_key}
                  type="button"
                  onClick={(event) => onEvent(o, event.currentTarget)}
                  style={{ "--cal-event-color": color(o.source_id) } as CSSProperties}
                >
                  <strong>{o.title}</strong>
                  {sourceName?.(o) && <span className="eut-cal-entry-source">{sourceName(o)}</span>}
                </button>
              ))}
          </div>
        ))}
        <div className="eut-cal-hours">
          {Array.from({ length: 24 }, (_, hour) => (
            <span key={hour}>{clock(hour * 60)}</span>
          ))}
        </div>
        {days.map((day, index) => {
          const iso = isoDate(day);
          return (
            <div className="eut-cal-time-day" key={iso} data-today={iso === todayIso ? "1" : "0"}>
              {Array.from({ length: 24 }, (_, hour) => (
                <button
                  type="button"
                  key={hour}
                  className="eut-cal-time-slot"
                  disabled={!onCreate}
                  aria-label={`${t("calendar.newEvent")}, ${formatCalendarShort(day, i18n.language, prefs)}, ${clock(hour * 60)}`}
                  onClick={() => onCreate?.(iso, minuteClock(hour * 60), minuteClock((hour + 1) * 60))}
                />
              ))}
              {placements[index]!.map((row) => (
                <button
                  key={row.occ.source_key}
                  type="button"
                  className="eut-cal-time-event"
                  aria-label={[clock(row.start), row.occ.title, sourceName?.(row.occ), row.occ.location]
                    .filter(Boolean)
                    .join(", ")}
                  data-compact={row.end - row.start <= 30}
                  style={
                    {
                      top: row.start * MINUTE_HEIGHT,
                      height: (row.end - row.start) * MINUTE_HEIGHT,
                      width: `calc(${100 / row.columns}% - 3px)`,
                      left: `${(row.column * 100) / row.columns}%`,
                      "--cal-event-color": color(row.occ.source_id),
                    } as CSSProperties
                  }
                  onClick={(event) => onEvent(row.occ, event.currentTarget)}
                >
                  <span>{clock(row.start)}</span>
                  <strong>{row.occ.title}</strong>
                  {sourceName?.(row.occ) && row.end - row.start >= 60 && (
                    <span className="eut-cal-entry-source">{sourceName(row.occ)}</span>
                  )}
                  {row.end - row.start >= 60 && row.occ.location && <span>{row.occ.location}</span>}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { AgendaOccurrence } from "@shared/types";
import { fromIso } from "@shared/occurrence";
import { formatCalendarDay, formatClockRange } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { NativeEventReminderControl } from "@/features/settings/NativeNotificationSetup";
import { CalendarOverlay } from "./CalendarOverlay";

export function EventDetails({
  occ,
  calendarName,
  calendarColor,
  sheet = false,
  readOnly = false,
  onEdit,
  onClose,
}: {
  occ: AgendaOccurrence;
  calendarName?: string;
  calendarColor?: string;
  sheet?: boolean;
  readOnly?: boolean;
  onEdit?: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const prefs = useAccountTemporal();
  const start = occ.viewer_start_time ?? occ.start_time;
  const when = [
    formatCalendarDay(fromIso(occ.viewer_date ?? occ.date), i18n.language, prefs),
    occ.all_day || !start
      ? t("calendar.allDay")
      : formatClockRange(start, occ.viewer_end_time ?? occ.end_time, i18n.language, prefs),
  ].join(" · ");
  const facts = [
    occ.recurrence ? t(`calendar.repeats.${occ.recurrence.freq}`) : null,
    occ.location || null,
    occ.time_zone ? t("calendar.timeZoneHint", { zone: occ.time_zone }) : null,
  ].filter((fact): fact is string => !!fact);
  return (
    <CalendarOverlay
      title={occ.title}
      onClose={onClose}
      sheet={sheet}
      heading={
        calendarName ? (
          <span className="eut-cal-event-label" style={{ "--cal-col": calendarColor } as CSSProperties}>
            {calendarName}
          </span>
        ) : undefined
      }
    >
      <div className="eut-cal-event-details">
        <p className="eut-cal-event-when">{when}</p>
        {facts.length > 0 && (
          <div className="eut-cal-card eut-cal-event-facts">
            {facts.map((fact) => (
              <p key={fact}>{fact}</p>
            ))}
          </div>
        )}
      </div>
      <NativeEventReminderControl occurrence={occ} />
      {readOnly && <p className="eut-field-hint">{t("calendar.subscription.readOnlyEvent")}</p>}
      {onEdit && (
        <button type="button" className="eut-cal-new" onClick={onEdit}>
          {t("calendar.editEvent")}
        </button>
      )}
    </CalendarOverlay>
  );
}

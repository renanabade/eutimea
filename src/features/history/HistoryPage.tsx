// src/features/history/HistoryPage.tsx: history of what was completed (read-only, factual). "What you did" in the
// last days, grouped by day. Since the 2026-11 redesign it lives inside Progress (/statistics); /history opens
// there. A removed item leaves here (the backend does not resolve a nonexistent title).

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useHistory } from "@/lib/completion";
import { isoDay, dateFromIso } from "@/lib/dates";
import { useToday } from "@/lib/useToday";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import { formatCalendarDay } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useBillingStatus } from "@/lib/assistant";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { FREE_HISTORY_DAYS } from "@shared/premium/limits";
import { groupHistoryByDay, relativeHistoryDay } from "./historyDays";
import "./history.css";

/**
 * What was completed, from most recent to oldest: 30 days with Premium, the same 7 of the Statistics preview
 * without it. The days are the account's, as on Today.
 */
export function HistoryDays() {
  const { t, i18n } = useTranslation();
  const billing = useBillingStatus();
  const days = billing.data?.features.statistics ? 30 : FREE_HISTORY_DAYS;
  const { data: entries, isLoading } = useHistory(days, !billing.isPending);
  const today = useToday();
  const timeZone = useAccountTimeZone();
  const temporal = useAccountTemporal();

  const todayIso = isoDay(today);
  const groups = useMemo(() => groupHistoryByDay(entries ?? [], timeZone), [entries, timeZone]);

  const dayLabel = (dayIso: string) => {
    const relative = relativeHistoryDay(dayIso, todayIso);
    if (relative) return t(`history.${relative}`);
    return formatCalendarDay(dateFromIso(dayIso), i18n.language, temporal);
  };

  if (billing.isPending || isLoading) return null;
  if (groups.length === 0) return <p className="hist-empty">{t("history.empty")}</p>;
  return (
    <div className="hist-days">
      {groups.map(([day, items]) => (
        <section className="hist-day" key={day}>
          <div className="hist-day-head">
            <h3 className="hist-day-label" data-today={day === todayIso ? "1" : "0"}>
              {dayLabel(day)}
            </h3>
            <span className="hist-day-rule" aria-hidden="true" />
          </div>
          <ul className="hist-list">
            {items.map((e, i) => (
              <li className="hist-item" key={`${day}-${i}`}>
                <span className="hist-item-check" aria-hidden="true">
                  ✓
                </span>
                <span className="hist-item-title">{e.title}</span>
                {/* Where it came from: what came from the Rhythm is "Hábito"; a factory default title comes out
                   translated. */}
                {e.source_type === "rhythm" ? (
                  <span className="hist-item-src">{t("history.habit")}</span>
                ) : (
                  e.source_title && (
                    <span className="hist-item-src">
                      {e.source_type
                        ? displaySourceTitle({ type: e.source_type, title: e.source_title }, t)
                        : e.source_title}
                    </span>
                  )
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

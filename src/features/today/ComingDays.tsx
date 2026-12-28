// src/features/today/ComingDays.tsx: "Coming days": what has a set date and calls for preparation. Read-only: the
// row opens the source page, where it is checked. No countdown, no red.
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { ComingLine } from "@shared/engines";
import { isoDate } from "@shared/occurrence";
import { dateFromIso } from "@/lib/dates";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { sourceColor, type SourceWithItems } from "@/lib/sources";
import { formatUpcomingDay } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import styles from "./comingDays.module.css";

const VISIBLE = 3;

/** In Studies, the subject says more than the source name. */
function originOf(line: ComingLine, source: SourceWithItems): { label: string | null; color: string } {
  const key = source.items.find((item) => item.id === line.item_id)?.payload.discipline;
  const disciplines =
    source.type === "planner" && Array.isArray(source.config.disciplines)
      ? (source.config.disciplines as { key?: unknown; label?: unknown; color?: unknown }[])
      : [];
  const discipline = disciplines.find((entry) => entry.key === key);
  return {
    label: typeof discipline?.label === "string" ? discipline.label : null,
    color: typeof discipline?.color === "string" ? discipline.color : sourceColor(source),
  };
}

export function ComingDays({
  lines,
  sources,
  today,
}: {
  lines: ComingLine[];
  sources: SourceWithItems[];
  today: Date;
}) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const [all, setAll] = useState(false);
  if (lines.length === 0) return null;

  const tomorrow = isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1));
  // One format for the whole list: weekday and date, in the account's format.
  const when = (iso: string) =>
    iso === tomorrow ? t("source.planner.dayTomorrow") : formatUpcomingDay(dateFromIso(iso), i18n.language, temporal);

  return (
    <section className={styles.coming} aria-labelledby="today-coming">
      <h2 id="today-coming" className={styles.title}>
        {t("today.coming.title")}
      </h2>
      <ul id="today-coming-list">
        {(all ? lines : lines.slice(0, VISIBLE)).map((line) => {
          const source = sources.find((entry) => entry.id === line.source_id);
          if (!source) return null;
          const origin = originOf(line, source);
          return (
            <li key={line.source_key}>
              <Link to="/source/$sourceId" params={{ sourceId: source.id }} className={styles.row}>
                <span className={styles.dot} style={{ background: origin.color }} aria-hidden="true" />
                <span className={styles.text}>
                  <span>{line.title}</span>
                  <span className={styles.from}>{origin.label ?? displaySourceTitle(source, t)}</span>
                </span>
                <time className={styles.when} dateTime={line.date}>
                  {when(line.date)}
                </time>
              </Link>
            </li>
          );
        })}
      </ul>
      {lines.length > VISIBLE && (
        <button
          type="button"
          className={styles.more}
          aria-expanded={all}
          aria-controls="today-coming-list"
          onClick={() => setAll(!all)}
        >
          {all ? t("today.coming.less") : t("today.coming.more", { count: lines.length - VISIBLE })}
        </button>
      )}
    </section>
  );
}

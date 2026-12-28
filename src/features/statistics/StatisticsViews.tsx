import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { StatisticsDay, StatisticsResponse, StatisticsSummary } from "@shared/statistics";
import { dateFromIso } from "@/lib/dates";
import { formatDayMonth } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import styles from "./statistics.module.css";

const dayDate = (day: string) => new Date(`${day}T12:00:00Z`);
const percent = (done: number, planned: number | null) => (planned ? Math.round((100 * done) / planned) : null);

function format(language: string, day: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(dayDate(day));
}

/** Day cited in a sentence or hint, in the account's format. */
function useDayMonth() {
  const { i18n } = useTranslation();
  const temporal = useAccountTemporal();
  return (day: string) => formatDayMonth(dateFromIso(day.slice(0, 10)), i18n.language, temporal);
}

/** Difference against the same stretch of the previous period, in text (never color only). */
function Delta({ now, before }: { now: number; before: number }) {
  const { t } = useTranslation();
  const diff = now - before;
  const key = diff > 0 ? "stats.delta.up" : diff < 0 ? "stats.delta.down" : "stats.delta.same";
  return (
    <small className={styles.delta} data-trend={diff > 0 ? "up" : diff < 0 ? "down" : "same"}>
      {t(key, { count: Math.abs(diff) })}
    </small>
  );
}

export function Summary({ data, streak = true }: { data: StatisticsResponse; streak?: boolean }) {
  const { t } = useTranslation();
  const dayMonth = useDayMonth();
  // Old-server clients do not send performed_planned: then the rate uses the total, as before.
  const onPlan = (summary: StatisticsSummary) => summary.performed_planned ?? summary.performed;
  const rate = percent(onPlan(data), data.planned);
  const previousRate = percent(onPlan(data.previous), data.previous.planned);
  return (
    <div className={styles.metrics}>
      <section>
        <span>{t("stats.metric.practices")}</span>
        <strong>{rate === null ? data.performed : `${rate}%`}</strong>
        {/* The planned count only exists since recording began: when that falls inside the period, the label says
           since when, so it does not look like a different figure from the Rhythm's. */}
        <small>
          {rate === null
            ? t("stats.metric.practicesDone", { count: data.performed })
            : data.covered_days < data.total_days
              ? t("stats.metric.practicesOfSince", {
                  done: onPlan(data),
                  planned: data.planned,
                  date: dayMonth(data.coverage_day),
                })
              : t("stats.metric.practicesOf", { done: onPlan(data), planned: data.planned })}
        </small>
        {!data.preview && rate !== null && previousRate !== null && <Delta now={rate} before={previousRate} />}
      </section>
      <section>
        <span>{t("stats.metric.tasks")}</span>
        <strong>{data.tasks}</strong>
        <small>{t("stats.metric.completions", { count: data.completions })}</small>
        {!data.preview && <Delta now={data.tasks} before={data.previous.tasks} />}
      </section>
      <section>
        <span>{t("stats.metric.activeDays")}</span>
        <strong>
          {data.active_days}
          <em>/{data.total_days}</em>
        </strong>
        <small>{t("stats.metric.activeDaysHint")}</small>
        {!data.preview && <Delta now={data.active_days} before={data.previous.active_days} />}
      </section>
      {/* The streak is today's, not the period's: in a period with no activity it disappears, instead of showing
         a figure that does not come from what is on screen. */}
      {streak && data.completions > 0 && (
        <section>
          <span>{t("stats.metric.streak")}</span>
          <strong>{data.streaks.active.current}</strong>
          <small>{t("stats.metric.streakHint", { count: data.streaks.active.current })}</small>
          <small className={styles.delta} data-trend="same">
            {t("stats.metric.best", { count: data.streaks.active.best })}
          </small>
        </section>
      )}
    </div>
  );
}

function level(value: number, max: number) {
  return value <= 0 || max <= 0 ? 0 : Math.max(1, Math.ceil((4 * value) / max));
}
function dayLabel(t: (key: string, options?: Record<string, unknown>) => string, day: StatisticsDay) {
  const rhythm = day.planned
    ? t("stats.cell.rhythm", { done: day.performed, planned: day.planned })
    : day.performed
      ? t("stats.cell.rhythmDone", { count: day.performed })
      : "";
  return [t("stats.cell.completions", { count: day.completions }), rhythm].filter(Boolean).join(" · ");
}

/** Week: one column per day. Month: calendar. Year: one pixel per day, one month per row. */
export function Consistency({ data }: { data: StatisticsResponse }) {
  const { t, i18n } = useTranslation();
  const dayMonth = useDayMonth();
  const lived = data.days.filter((day) => day.date <= data.today);
  const max = Math.max(1, ...lived.map((day) => day.completions));
  if (data.period === "week")
    return (
      <div className={styles.week}>
        {data.days.map((day) => {
          const future = day.date > data.today;
          const rate = percent(day.performed, day.planned);
          return (
            <div
              key={day.date}
              className={styles.weekDay}
              data-future={future || undefined}
              data-today={day.date === data.today || undefined}
            >
              <span>{format(i18n.language, day.date, { weekday: "short" })}</span>
              <div className={styles.weekBar} aria-hidden="true">
                <i style={{ height: `${future ? 0 : (rate ?? Math.min(100, day.performed * 34))}%` }} />
              </div>
              <strong>{future ? "–" : day.planned ? `${day.performed}/${day.planned}` : day.performed}</strong>
              <small>
                {future ? t("stats.coverage.future") : t("stats.cell.completions", { count: day.completions })}
              </small>
            </div>
          );
        })}
      </div>
    );
  if (data.period === "month") {
    const lead = (dayDate(data.start).getUTCDay() + 6) % 7;
    return (
      <div className={styles.month} role="list">
        {Array.from({ length: lead }, (_, index) => (
          <span key={`lead-${index}`} aria-hidden="true" />
        ))}
        {data.days.map((day) => {
          const future = day.date > data.today;
          const complete = !!day.planned && day.performed >= day.planned;
          return (
            <div
              key={day.date}
              role="listitem"
              className={styles.monthDay}
              data-level={future ? undefined : level(day.completions, max)}
              data-complete={complete || undefined}
              data-today={day.date === data.today || undefined}
              title={future ? undefined : `${dayMonth(day.date)}: ${dayLabel(t, day)}`}
            >
              <span>{Number(day.date.slice(8))}</span>
              <span className="eut-sr-only">{future ? t("stats.coverage.future") : dayLabel(t, day)}</span>
            </div>
          );
        })}
      </div>
    );
  }
  const months = Array.from({ length: 12 }, (_, month) =>
    data.days.filter((day) => Number(day.date.slice(5, 7)) === month + 1),
  );
  return (
    <div className={styles.year}>
      {months.map((days, month) => (
        <div key={month} className={styles.yearRow}>
          <span>
            {format(i18n.language, `${data.start.slice(0, 4)}-${String(month + 1).padStart(2, "0")}-01`, {
              month: "short",
            })}
          </span>
          <div role="list">
            {days.map((day) => (
              <i
                key={day.date}
                role="listitem"
                data-level={day.date > data.today ? undefined : level(day.completions, max)}
                data-complete={(!!day.planned && day.performed >= day.planned) || undefined}
                title={day.date > data.today ? undefined : `${dayMonth(day.date)}: ${dayLabel(t, day)}`}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Legend() {
  const { t } = useTranslation();
  return (
    <div className={styles.legend} aria-hidden="true">
      <span>{t("stats.legend.less")}</span>
      {[0, 1, 2, 3, 4].map((value) => (
        <i key={value} data-level={value} />
      ))}
      <span>{t("stats.legend.more")}</span>
      <span className={styles.legendComplete}>
        <i data-complete="1" data-level="2" />
        {t("stats.legend.complete")}
      </span>
    </div>
  );
}

// Tools with their own screen: the row becomes a shortcut to it.
const TOOL_ROUTES: Record<string, "/rhythm" | "/tasks" | "/calendar" | "/reading"> = {
  rhythm: "/rhythm",
  tasks: "/tasks",
  calendar: "/calendar",
  reading_list: "/reading",
};

function Bars({
  rows,
}: {
  rows: { key: string; label: string; value: number; detail?: string; to?: (typeof TOOL_ROUTES)[string] }[];
}) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className={styles.bars}>
      {rows.map((row) => (
        <li key={row.key}>
          <span>
            {row.to ? (
              <Link to={row.to} className={styles.barLink}>
                {row.label}
              </Link>
            ) : (
              row.label
            )}
          </span>
          <div aria-hidden="true">
            <i style={{ width: `${(100 * row.value) / max}%` }} />
          </div>
          <strong>{row.detail ?? row.value}</strong>
        </li>
      ))}
    </ul>
  );
}

export function Habits({ data }: { data: StatisticsResponse }) {
  const { t } = useTranslation();
  if (!data.habits.length) return <p>{t("stats.habits.empty")}</p>;
  return (
    <ul className={styles.habits}>
      {data.habits.map((habit) => {
        const rate = percent(habit.performed, habit.planned);
        return (
          <li key={habit.item_id}>
            <div>
              <span>
                {habit.title || t("stats.habits.removed")}
                {habit.title && habit.status === "removed" && <> {t("stats.habits.statusRemoved")}</>}
                {habit.title && habit.status === "paused" && <> {t("stats.habits.statusPaused")}</>}
              </span>
              <small>
                {habit.streak > 0 ? t("stats.habits.streak", { count: habit.streak }) : t("stats.habits.noStreak")}
                {habit.best_streak > habit.streak ? ` · ${t("stats.metric.best", { count: habit.best_streak })}` : ""}
              </small>
            </div>
            <div className={styles.habitTrack} aria-hidden="true">
              <i style={{ width: `${rate ?? 0}%` }} />
            </div>
            <strong>
              {rate === null ? t("stats.habits.times", { count: habit.done }) : `${habit.performed}/${habit.planned}`}
            </strong>
          </li>
        );
      })}
    </ul>
  );
}

/** Active days from which the per-weekday and per-tool bars appear. */
const EARLY_DAYS = 7;

export function StatisticsContent({ data }: { data: StatisticsResponse }) {
  const { t, i18n } = useTranslation();
  const dayMonth = useDayMonth();
  const weekdays = data.weekdays.map((entry) => ({
    key: String(entry.dow),
    // 2026-09-07 is a Monday: the localized weekday comes from a fixed date.
    label: format(i18n.language, `2026-09-${String(6 + (entry.dow === 0 ? 7 : entry.dow)).padStart(2, "0")}`, {
      weekday: "short",
    }),
    value: entry.completions,
  }));
  const best = [...data.weekdays].sort((a, b) => b.completions - a.completions)[0];
  const parts = data.parts.map((entry) => ({
    key: entry.part,
    label: t(`stats.part.${entry.part}`),
    value: entry.completions,
  }));
  const toolRows = data.tools.map((tool) => ({
    key: tool.type,
    label: t(`stats.tool.${tool.type}`, { defaultValue: tool.type }),
    value: tool.completions,
    to: TOOL_ROUTES[tool.type],
  }));
  const sourceRows = data.sources.map((source) => ({
    key: source.source_id,
    label: source.title || t(`stats.tool.${source.type}`, { defaultValue: source.type }),
    value: source.completions,
  }));
  const areaRows = data.areas.map((area) => ({ key: area.category_id, label: area.name, value: area.completions }));
  // Account with less than a week of active days: per-weekday and per-tool bars say nothing yet. The summary, the
  // week and the practices stay, and a line says when the rest arrives.
  const early = data.history.active_days < EARLY_DAYS;
  return (
    <>
      {/* The streak already opens Progress: here the summary does not repeat it. */}
      <Summary data={data} streak={false} />
      <section className={styles.section} aria-labelledby="stats-consistency">
        <div className={styles.sectionHead}>
          <h2 id="stats-consistency">
            {data.preview ? t("stats.preview.label") : t(`stats.consistency.${data.period}`)}
          </h2>
          <p>
            {data.streaks.rhythm.current > 0
              ? t("stats.rhythmStreak", { count: data.streaks.rhythm.current })
              : t("stats.consistency.hint")}
          </p>
        </div>
        <Consistency data={data} />
        {data.period !== "week" && <Legend />}
      </section>
      <div className={early ? undefined : styles.lower}>
        <section className={styles.section} aria-labelledby="stats-habits">
          <div className={styles.sectionHead}>
            <h2 id="stats-habits">{t("stats.habits.title")}</h2>
            <p>{t("stats.habits.description")}</p>
          </div>
          <Habits data={data} />
          <Link to="/rhythm" className={styles.link}>
            {t("stats.openRhythm")}
          </Link>
        </section>
        {!early && (
          <section className={styles.section} aria-labelledby="stats-when">
            <div className={styles.sectionHead}>
              <h2 id="stats-when">{t("stats.when.title")}</h2>
              <p>
                {best && best.completions > 0
                  ? t("stats.when.best", {
                      day: format(
                        i18n.language,
                        `2026-09-${String(6 + (best.dow === 0 ? 7 : best.dow)).padStart(2, "0")}`,
                        { weekday: "long" },
                      ),
                    })
                  : t("stats.when.empty")}
              </p>
            </div>
            {/* With no completions in the period, zeroed bars say nothing: the text above already explains. */}
            {best && best.completions > 0 && (
              <>
                <Bars rows={weekdays} />
                <h3>{t("stats.part.title")}</h3>
                <Bars rows={parts} />
              </>
            )}
          </section>
        )}
      </div>
      {!early && (
        <section className={styles.section} aria-labelledby="stats-where">
          <div className={styles.sectionHead}>
            <h2 id="stats-where">{t("stats.where.title")}</h2>
            <p>{t("stats.where.description")}</p>
          </div>
          {toolRows.length ? (
            <div className={styles.where}>
              <div>
                <h3>{t("stats.tools.title")}</h3>
                <Bars rows={toolRows} />
              </div>
              <div>
                <h3>{t("stats.sources.title")}</h3>
                <Bars rows={sourceRows} />
              </div>
              <div>
                <h3>{t("stats.areas.title")}</h3>
                {areaRows.length ? <Bars rows={areaRows} /> : <p>{t("stats.areas.empty")}</p>}
              </div>
            </div>
          ) : (
            <>
              <p>{t("stats.tools.empty")}</p>
              <Link to="/" className={styles.link}>
                {t("stats.empty.today")}
              </Link>
            </>
          )}
        </section>
      )}
      <p className={styles.footnote}>
        {data.history.since
          ? t("stats.history.summary", {
              date: dayMonth(data.history.since),
              count: data.history.completions,
              days: data.history.active_days,
            })
          : t("stats.history.none")}{" "}
        {data.covered_days < data.total_days ? t("stats.coverage.note", { date: dayMonth(data.coverage_day) }) : ""}
      </p>
    </>
  );
}

export function summaryIsEmpty(summary: StatisticsSummary) {
  return summary.completions === 0 && !summary.planned;
}

/** Summary, month and practices in a narrow column: the same interface as the screen, for presenting. */
export function StatisticsCompact({ data }: { data: StatisticsResponse }) {
  const { t } = useTranslation();
  return (
    <div className={styles.compact}>
      <Summary data={data} />
      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <h2>{t(`stats.consistency.${data.period}`)}</h2>
        </div>
        <Consistency data={data} />
        <Legend />
      </section>
      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <h2>{t("stats.habits.title")}</h2>
        </div>
        <Habits data={data} />
      </section>
    </div>
  );
}

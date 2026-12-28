// src/features/statistics/RoutineInsights.tsx: routine patterns in Statistics. The computation and the plan cut
// come from the server (shared/routineInsights.ts): without Premium, blocked patterns arrive only as metadata, and
// the preview here is a blurred skeleton, never a real number.
import { useTranslation } from "react-i18next";
import type {
  BestPeriodValue,
  EarlyStartValue,
  HardestWeekdayValue,
  MonthDeltaValue,
  OpenInsight,
  RoutineInsight,
  RoutineInsightsResponse,
} from "@shared/routineInsights";
import { useStatisticsInsights } from "@/lib/statistics";
import { usePremiumModal } from "@/features/premium/PremiumModal";
import styles from "./statistics.module.css";

type T = (key: string, options?: Record<string, unknown>) => string;

function Card({
  title,
  highlight,
  body,
  children,
}: {
  title: string;
  highlight?: string;
  body?: string;
  children?: React.ReactNode;
}) {
  return (
    <article className={styles.insight}>
      <h3>{title}</h3>
      {highlight && <strong>{highlight}</strong>}
      {body && <p>{body}</p>}
      {children}
    </article>
  );
}

function Collecting({
  title,
  observed,
  min,
  lockedLabel,
}: {
  title: string;
  observed: number;
  min: number;
  lockedLabel?: string;
}) {
  const { t } = useTranslation();
  const label = lockedLabel ?? t("stats.insights.collectingPremium", { count: Math.min(observed, min), min });
  return (
    <article className={styles.insight} data-collecting="1">
      <h3>{title}</h3>
      <span
        className={styles.insightBar}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={min}
        aria-valuenow={Math.min(observed, min)}
      >
        <i style={{ width: `${Math.round((Math.min(observed, min) / min) * 100)}%` }} />
      </span>
      <p>{label}</p>
    </article>
  );
}

function periodName(t: T, period: string) {
  return t(`stats.part.${period}`);
}

function bestPeriodCard(t: T, value: BestPeriodValue, window: number, language: string) {
  if (value.kind === "habit") {
    const name = value.title ?? t("stats.insights.habitUnnamed");
    // F-16: two practices with the same name carry the period along, when there is one.
    const label = value.homonym && value.period ? `${name} (${periodName(t, value.period)})` : name;
    return {
      title: t("stats.insights.habitTitle"),
      highlight: `${new Intl.NumberFormat(language).format(value.pct)}%`,
      body: t(window <= 7 ? "stats.insights.habitWeek" : "stats.insights.habitWindow", {
        habit: label,
        pct: value.pct,
        window,
      }),
    };
  }
  const highlight = t("stats.insights.periodHighlight", { period: periodName(t, value.period), pct: value.pct });
  if (value.kind === "single")
    return {
      title: t("stats.insights.bestTitle"),
      highlight,
      body: t("stats.insights.single", { prep: t(`stats.insights.prep.${value.period}`), pct: value.pct, window }),
    };
  return {
    title: t("stats.insights.bestTitle"),
    highlight,
    body: t("stats.insights.best", { prep: t(`stats.insights.prep.${value.period}`) }),
  };
}

function weekdayCard(t: T, value: HardestWeekdayValue, language: string) {
  if (value.kind === "steady")
    return {
      title: t("stats.insights.steadyTitle"),
      highlight: t("stats.insights.steadyHighlight", { pct: value.pct }),
      body: t("stats.insights.steadyBody"),
    };
  // 2023-01-01 was a Sunday: day 1 + weekday gives the right weekday name.
  const name = new Intl.DateTimeFormat(language, { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2023, 0, 1 + value.weekday, 12)),
  );
  const weekday = name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
  return {
    title: t("stats.insights.hardTitle"),
    highlight: t("stats.insights.hardHighlight", { weekday, pct: value.pct }),
    body: t("stats.insights.hardBody"),
  };
}

function earlyCard(t: T, value: EarlyStartValue, language: string) {
  const values = { early: value.early_pct, late: value.late_pct };
  if (value.kind === "late")
    return {
      title: t("stats.insights.lateTitle"),
      highlight: t("stats.insights.lateHighlight", values),
      body: t("stats.insights.lateBody", values),
    };
  if (value.kind === "percent")
    return {
      title: t("stats.insights.earlyTitle"),
      highlight: t("stats.insights.earlyPercent", values),
      body: t("stats.insights.earlyPercentBody"),
    };
  const capped = value.mult.endsWith("+");
  const mult = `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(Number(value.mult.replace("+", "")))}×${capped ? "+" : ""}`;
  return {
    title: t("stats.insights.earlyTitle"),
    highlight: t("stats.insights.earlyRatio", { mult }),
    body: t("stats.insights.earlyRatioBody", values),
  };
}

function monthLine(t: T, value: MonthDeltaValue) {
  const delta = value.delta_pp > 0 ? `+${value.delta_pp}` : value.delta_pp < 0 ? `−${Math.abs(value.delta_pp)}` : "0";
  return t("stats.insights.month", { pct: value.curr_pct, delta });
}

const find = <I extends RoutineInsight["id"]>(data: RoutineInsightsResponse, id: I) =>
  data.insights.find((insight) => insight.id === id);

/** The whole panel, with the response already. Separated to make it easy to test the screen rule. */
export function RoutineInsightsPanel({ data }: { data: RoutineInsightsResponse }) {
  const { t, i18n } = useTranslation();
  const premium = usePremiumModal();
  const observed = data.observedDays;
  const best = find(data, "best_period") as OpenInsight | undefined;
  const weekday = find(data, "hardest_weekday");
  const early = find(data, "early_start_impact");
  const month = find(data, "month_delta");
  const heading = (
    <h2 id="routine-insights-title" className={styles.blockTitle}>
      {t("stats.insights.title")}
    </h2>
  );

  // 0 to 2 days: a calm collection card, no error and no empty screen.
  if (!best || !best.ready) {
    return (
      <section className={styles.insights} aria-labelledby="routine-insights-title">
        {heading}
        <div className={styles.insightGrid}>
          <Collecting
            title={t("stats.insights.collectTitle")}
            observed={observed}
            min={best?.minDays ?? 3}
            lockedLabel={t("stats.insights.collect", {
              count: Math.min(observed, best?.minDays ?? 3),
              min: best?.minDays ?? 3,
            })}
          />
        </div>
      </section>
    );
  }

  const bestValue = best.id === "best_period" ? best.value : null;
  const bestCard = bestValue ? bestPeriodCard(t, bestValue, best.window, i18n.language) : null;
  const lockedPreview = !data.premium && observed >= 14;
  const later = (
    insight: RoutineInsight | undefined,
    title: string,
    empty: string,
    render: (insight: OpenInsight) => { title: string; highlight: string; body: string } | null,
  ) => {
    if (!insight) return null;
    if (insight.locked) {
      if (lockedPreview) return null;
      return (
        <Collecting
          title={title}
          observed={observed}
          min={insight.minDays}
          lockedLabel={t("stats.insights.lockedFree", { min: insight.minDays })}
        />
      );
    }
    if (!insight.ready) return <Collecting title={title} observed={observed} min={insight.minDays} />;
    const card = render(insight);
    return card ? <Card {...card} /> : <Card title={title} body={empty} />;
  };

  return (
    <section className={styles.insights} aria-labelledby="routine-insights-title">
      {heading}
      <div className={styles.insightGrid}>
        {bestCard ? (
          <Card {...bestCard} />
        ) : (
          <Card title={t("stats.insights.bestTitle")} body={t("stats.insights.notEnough")} />
        )}
        {later(weekday, t("stats.insights.weekdayName"), t("stats.insights.weekdayEmpty"), (insight) =>
          insight.id === "hardest_weekday" && insight.value ? weekdayCard(t, insight.value, i18n.language) : null,
        )}
        {later(early, t("stats.insights.earlyName"), t("stats.insights.earlyEmpty"), (insight) =>
          insight.id === "early_start_impact" && insight.value ? earlyCard(t, insight.value, i18n.language) : null,
        )}
        {lockedPreview && (
          <article className={styles.insightPreview}>
            {/* Illustrative skeleton: the server does not send the values without Premium. */}
            <div className={styles.insightBlur} aria-hidden="true">
              {[t("stats.insights.weekdayName"), t("stats.insights.earlyName")].map((title) => (
                <div key={title}>
                  <h3>{title}</h3>
                  <i />
                  <i />
                  <i />
                </div>
              ))}
            </div>
            <p>{t("stats.insights.previewBody")}</p>
            <button type="button" className="eut-btn-solid" onClick={premium.open}>
              {t("stats.insights.previewAction")}
            </button>
          </article>
        )}
      </div>
      {month && !month.locked && month.id === "month_delta" && month.value && (
        <p className={styles.insightMonth}>{monthLine(t, month.value)}</p>
      )}
      {premium.modal}
    </section>
  );
}

export function RoutineInsights() {
  const insights = useStatisticsInsights();
  if (!insights.data) return null;
  return <RoutineInsightsPanel data={insights.data} />;
}

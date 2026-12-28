import { useState } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/lib/api";
import { useStatistics, useStatisticsPreview } from "@/lib/statistics";
import { useToday } from "@/lib/useToday";
import { dateFromIso, isoDay } from "@/lib/dates";
import { formatDayMonth, type TemporalPreferences } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useWeekStart } from "@/features/calendar/useWeekStart";
import {
  addDays,
  periodBounds,
  STATISTICS_HISTORY_DAYS,
  STATISTICS_PERIODS,
  type StatisticsPeriod,
} from "@shared/statistics";
import { StatisticsContent, summaryIsEmpty } from "./StatisticsViews";
import { ProgressOverview, progressIsBlank } from "./ProgressOverview";
import { RoutineInsights } from "./RoutineInsights";
import { usePremiumModal } from "@/features/premium/PremiumModal";
import { FriendsSection } from "@/features/today/FriendsSection";
import { ShareRequests } from "@/features/share/ShareRequests";
import { useFriends } from "@/lib/friends";
import { useAccountStreak } from "@/lib/completion";
import { HistoryDays } from "@/features/history/HistoryPage";
import tabs from "@/components/tabs.module.css";
import styles from "./statistics.module.css";

function movePeriod(anchor: string, period: StatisticsPeriod, amount: number): string {
  if (period === "week") return addDays(anchor, amount * 7);
  const [year, month] = anchor.split("-").map(Number);
  const shifted =
    period === "month"
      ? new Date(Date.UTC(year!, month! - 1 + amount, 1, 12))
      : new Date(Date.UTC(year! + amount, 0, 1, 12));
  return shifted.toISOString().slice(0, 10);
}

function periodLabel(
  period: StatisticsPeriod,
  start: string,
  end: string,
  language: string,
  temporal: TemporalPreferences,
): string {
  const date = (day: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  if (period === "year") return start.slice(0, 4);
  if (period === "month") {
    const label = date(start, { month: "long", year: "numeric" });
    return label.charAt(0).toLocaleUpperCase(language) + label.slice(1);
  }
  return `${formatDayMonth(dateFromIso(start), language, temporal)} – ${formatDayMonth(dateFromIso(end), language, temporal)}`;
}

/** Without Premium, only the account's own real totals: no sample chart inside the app. */
function Locked() {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const preview = useStatisticsPreview();
  const counted = preview.data && preview.data.completions > 0 ? preview.data : null;
  return (
    <div className={styles.locked}>
      <div>
        <h2>{t(counted ? "stats.locked.countedTitle" : "stats.locked.title")}</h2>
        <p>
          {counted
            ? t("stats.locked.counted", {
                count: counted.completions,
                days: counted.active_days,
                date: counted.since
                  ? formatDayMonth(dateFromIso(counted.since.slice(0, 10)), i18n.language, temporal)
                  : "",
              })
            : t("stats.locked.description")}
        </p>
      </div>
      <PlanButton />
    </div>
  );
}

/** The plan opens right there (modal on annual on the web; store in the app), without going to Settings. */
function PlanButton() {
  const { t } = useTranslation();
  const premium = usePremiumModal();
  return (
    <>
      <button type="button" className="eut-btn-solid" onClick={premium.open}>
        {t("stats.locked.action")}
      </button>
      {premium.modal}
    </>
  );
}

/** Preview without Premium at the edge: only appears when the person tries to leave the last 7 days. */
function PreviewLimit() {
  const { t } = useTranslation();
  return (
    <div className={styles.locked} role="status">
      <div>
        <h2>{t("stats.preview.limitTitle")}</h2>
        <p>{t("stats.preview.limitBody")}</p>
      </div>
      <PlanButton />
    </div>
  );
}

/** Account with no completion: says where the numbers come from and leads to the action that generates them. */
function Empty() {
  const { t } = useTranslation();
  return (
    <div className={styles.empty}>
      <h2>{t("stats.empty.title")}</h2>
      <p>{t("stats.empty.description")}</p>
      <div className={styles.emptyActions}>
        <Link to="/" className="eut-btn-solid">
          {t("stats.empty.today")}
        </Link>
        <Link to="/rhythm" className="eut-btn-outline">
          {t("stats.openRhythm")}
        </Link>
      </div>
    </div>
  );
}

type ProgressTab = "overview" | "friends" | "stats";

/**
 * Progress (2026-11 redesign): tabs for Streak, Friends and Statistics/History. The route stays /statistics so
 * links and the preview paywall do not break.
 */
export function StatisticsPage() {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const navigate = useNavigate();
  const location = useRouterState({ select: (s) => ({ hash: s.location.hash, search: s.location.searchStr }) });
  const hash = location.hash.replace(/^#/, "");
  const tabParam = new URLSearchParams(location.search).get("tab");
  const activeTab: ProgressTab =
    hash === "progress-friends" || tabParam === "friends"
      ? "friends"
      : hash === "progress-history" || tabParam === "stats"
        ? "stats"
        : "overview";

  const selectTab = (next: ProgressTab) => {
    void navigate({
      to: "/statistics",
      search: (next === "overview" ? {} : { tab: next }) as never,
      replace: true,
    });
  };

  const today = isoDay(useToday());
  const weekStart = useWeekStart();
  const [period, setPeriod] = useState<StatisticsPeriod>("week");
  const [anchor, setAnchor] = useState(today);
  const stats = useStatistics(period, anchor);
  const streak = useAccountStreak().data;
  const friends = useFriends(!!streak && !streak.progress_hidden);
  const friendList = friends.data?.friends ?? [];
  const starterShown = progressIsBlank(streak);
  const { start, end } = periodBounds(period, anchor, weekStart);
  const next = movePeriod(anchor, period, 1);
  const canNext = next <= today;
  const previous = movePeriod(anchor, period, -1);
  const canPrevious = periodBounds(period, previous, weekStart).end >= addDays(today, -STATISTICS_HISTORY_DAYS);
  const locked = stats.error instanceof ApiError && stats.error.status === 402;
  // Without Premium the response is the window of the last 7 days: another period or week is the limit.
  const preview = !!stats.data?.preview;
  const [atLimit, setAtLimit] = useState(false);
  const choosePeriod = (value: StatisticsPeriod) => {
    if (preview && value !== "week") {
      setAtLimit(true);
      return;
    }
    setPeriod(value);
    setAnchor(today);
  };
  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <header className={styles.header}>
          <div>
            <h1 className="eut-type-page-title">{t("progress.title")}</h1>
            <p>{t("progress.lead")}</p>
          </div>
        </header>

        <div
          className={`${tabs.tabs} ${tabs.fill} ${styles.tabs}`}
          role="tablist"
          aria-label={t("progress.tabs.label")}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            onClick={() => selectTab("overview")}
          >
            {t("progress.tabs.streak")}
          </button>
          <button type="button" role="tab" aria-selected={activeTab === "friends"} onClick={() => selectTab("friends")}>
            <span>{t("friends.title")}</span>
            {friendList.length > 0 && <span className={styles.tabCount}>{friendList.length}</span>}
          </button>
          <button type="button" role="tab" aria-selected={activeTab === "stats"} onClick={() => selectTab("stats")}>
            {t("stats.title")}
          </button>
        </div>

        {activeTab === "overview" &&
          (streak?.progress_hidden ? (
            <div className={styles.empty}>
              <p>{t("progress.hiddenNotice")}</p>
              <div className={styles.emptyActions}>
                <Link to="/settings" hash="settings-preferences" className="eut-btn-outline">
                  {t("progress.hiddenAction")}
                </Link>
              </div>
            </div>
          ) : (
            <ProgressOverview />
          ))}

        {activeTab === "friends" && (
          <div className={styles.friendRequests}>
            <ShareRequests />
          </div>
        )}
        {activeTab === "friends" &&
          (streak?.progress_hidden ? (
            <div className={styles.empty}>
              <p>{t("progress.hiddenNotice")}</p>
              <div className={styles.emptyActions}>
                <Link to="/settings" hash="settings-preferences" className="eut-btn-outline">
                  {t("progress.hiddenAction")}
                </Link>
              </div>
            </div>
          ) : (
            <div className={styles.friendsPanel}>
              <FriendsSection />
            </div>
          ))}

        {activeTab === "stats" && (
          <>
            {/* Statistics open from the first check on (R2-09): summary, patterns in collection and history. */}
            {!locked && (
              <div className={styles.toolbar}>
                <div className={`${tabs.tabs} ${tabs.fill}`} role="group" aria-label={t("stats.period.label")}>
                  {STATISTICS_PERIODS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={period === value}
                      onClick={() => choosePeriod(value)}
                    >
                      {t(`stats.period.${value}`)}
                    </button>
                  ))}
                </div>
                <div className={styles.navigation}>
                  <button
                    type="button"
                    disabled={!canPrevious}
                    onClick={() =>
                      preview
                        ? setAtLimit(true)
                        : setAnchor(
                            previous < addDays(today, -STATISTICS_HISTORY_DAYS)
                              ? addDays(today, -STATISTICS_HISTORY_DAYS)
                              : previous,
                          )
                    }
                    aria-label={t("stats.period.previous")}
                  >
                    ←
                  </button>
                  <span>
                    {preview ? t("stats.preview.label") : periodLabel(period, start, end, i18n.language, temporal)}
                  </span>
                  <button
                    type="button"
                    disabled={!canNext}
                    onClick={() => setAnchor(next)}
                    aria-label={t("stats.period.next")}
                  >
                    →
                  </button>
                </div>
              </div>
            )}
            {preview && atLimit && <PreviewLimit />}
            {stats.isPending ? (
              <p className={styles.notice}>{t("common.loading")}</p>
            ) : locked ? (
              <Locked />
            ) : stats.isError ? (
              <div className={styles.empty} role="alert">
                <h2>{t("stats.error.title")}</h2>
                <p>{t("stats.error.description")}</p>
                <button type="button" className="eut-btn-outline" onClick={() => void stats.refetch()}>
                  {t("common.retry")}
                </button>
              </div>
            ) : stats.data && !stats.data.history.since && summaryIsEmpty(stats.data) ? (
              starterShown ? null : (
                <Empty />
              )
            ) : stats.data ? (
              <>
                <RoutineInsights />
                <StatisticsContent data={stats.data} />
              </>
            ) : null}
            <section id="progress-history" className={styles.history} aria-labelledby="progress-history-title">
              <h2 id="progress-history-title" className={styles.blockTitle}>
                {t("history.title")}
              </h2>
              <HistoryDays />
            </section>
          </>
        )}
      </div>
    </main>
  );
}

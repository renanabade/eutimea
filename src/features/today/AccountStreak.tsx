// src/features/today/AccountStreak.tsx: the account streak in Today (ARCHITECTURE §13). In Today it is a badge on
// the title line: the flame and the number, dimmed until the day counts. Tapping opens Progress, where the week,
// the freezes and the pause live (ProgressOverview). A short line below the title only appears when there is
// something to say (recovery, first week, milestone of the day). Number and rule come from the server.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAccountStreak, type AccountStreakResponse } from "@/lib/completion";
import styles from "./accountStreak.module.css";
import { shouldCelebrate, StreakCelebration } from "./StreakCelebration";

const FLAME =
  "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z";
/** The visible goal of the first week (docs/ARCHITECTURE.md §13). */
export const FIRST_WEEK = 7;
/** Reading order of what counted today: the Rhythm first, as in Today. */
const KINDS = ["rhythm", "workout", "reading", "tasks", "cycle", "planner", "list", "reading_list"] as const;

export function Flame({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d={FLAME} />
    </svg>
  );
}

/** What counted today, in words; with nothing counted, what is missing to count. */
export function useTodayCounted(data: AccountStreakResponse): { text: string; lit: boolean } {
  const { t, i18n } = useTranslation();
  const parts = KINDS.filter((kind) => (data.today_counts[kind] ?? 0) > 0).map((kind) =>
    t(`today.account.kind.${kind}`, { count: data.today_counts[kind] }),
  );
  if (!parts.length)
    return { text: t(data.current > 0 ? "today.account.todayNot" : "today.account.start"), lit: false };
  const list = new Intl.ListFormat(i18n.language, { style: "long", type: "conjunction" }).format(parts);
  return { text: t("today.account.todayCounted", { what: list }), lit: true };
}

/** The streak week: one dot per day, with the state spoken for screen readers. */
export function StreakWeek({ data, className }: { data: AccountStreakResponse; className?: string }) {
  const { t, i18n } = useTranslation();
  const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: "narrow", timeZone: "UTC" });
  return (
    <span
      className={`${styles.week}${className ? ` ${className}` : ""}`}
      role="list"
      aria-label={t("today.streak.week")}
    >
      {data.week.map((day) => {
        const letter = weekday.format(new Date(`${day.date}T12:00:00Z`));
        return (
          <span key={day.date} role="listitem" className={styles.day}>
            <i data-state={day.state} />
            <small aria-hidden="true">{letter}</small>
            <span className={styles.sr}>
              {letter} · {t(`today.account.state.${day.state}`)}
            </span>
          </span>
        );
      })}
    </span>
  );
}

export function AccountStreak({ hasPractice = true }: { hasPractice?: boolean }) {
  const { data, isError, refetch } = useAccountStreak();
  const [bump, setBump] = useState(false);
  const [cheer, setCheer] = useState(false);
  const previous = useRef<boolean | null>(null);
  const latest = useRef(data);
  latest.current = data;
  const credited = data?.today_credited;
  const celebrationsHidden = data?.celebrations_hidden;

  useEffect(() => {
    if (credited == null) return;
    const was = previous.current;
    previous.current = credited;
    if (!credited || celebrationsHidden) {
      // Unchecked (or turned off celebrations) with the flame screen open: it closes right away, without passing
      // through "0 day streak".
      setBump(false);
      setCheer(false);
      return;
    }
    if (was !== false) return;
    setBump(true);
    let alive = true;
    const timer = window.setTimeout(() => setBump(false), 900);
    // The flame screen comes in after the checked circle's bounce, once a day, with the week already read from the
    // server: the cache could be from before the first practice and show rest days as "did not count".
    const cheerTimer = window.setTimeout(() => {
      void refetch().finally(() => {
        const now = latest.current;
        if (alive && now?.today_credited && now.current >= 1 && shouldCelebrate(now)) setCheer(true);
      });
    }, 650);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.clearTimeout(cheerTimer);
    };
  }, [credited, celebrationsHidden, refetch]);

  const closeCheer = useCallback(() => setCheer(false), []);

  // While the streak loads, whoever already has a practice sees the card's space reserved: without this the card
  // came in later and pushed the habit down right at the moment of the tap. An error does not keep pretending to
  // load.
  if (!data) return hasPractice && !isError ? <StreakPlaceholder /> : null;
  if (data.progress_hidden) return null;
  // Account that has nothing to check yet: the first habit is the subject, not a zero.
  if (!hasPractice && data.current === 0 && data.best === 0) return null;
  return (
    <>
      <StreakBadge data={data} bump={bump} />
      {cheer && data.today_credited && data.current >= 1 && <StreakCelebration data={data} onClose={closeCheer} />}
    </>
  );
}

/** The badge's space, without content, while the streak has not arrived. */
function StreakPlaceholder() {
  return (
    <span className={styles.badge} data-loading="1" aria-hidden="true">
      <i className={styles.ghostBadge} />
    </span>
  );
}

/** The line worth saying today; with nothing special, none (the badge already says the number). */
function useStreakLine(data: AccountStreakResponse): string | null {
  const { t } = useTranslation();
  const { current, best, recovery } = data;
  const credited = !!data.today_credited;
  // The first week has a single target: 7 days in a row. As long as the account has never got there, the line
  // counts "day N of 7" (one check per day is enough). If the streak falls before that, it restarts at day 1
  // without commenting on the fall.
  const firstWeek = best < FIRST_WEEK && !recovery;
  if (recovery)
    return t("today.account.recover", { streak: recovery.streak, done: recovery.done, needed: recovery.needed });
  if (firstWeek && data.yesterday === "frozen" && current > 0)
    return t("today.account.weekGoalFrozen", { day: credited ? current : current + 1 });
  if (firstWeek && credited)
    return t(current === 1 ? "today.account.weekGoalFirst" : "today.account.weekGoalDay", { day: current });
  if (firstWeek && current > 0) return t("today.account.weekGoalOpen", { day: current + 1 });
  if (current === 0 && best > 0) return t("today.account.restart");
  if (data.reward.granted_today === "premium_days") return t("today.account.rewardToday");
  // Milestone only on the day it happens, and with the day already counted.
  if (credited && data.milestones.today === current && !data.celebrations_hidden)
    return t("today.account.milestoneToday", { days: data.milestones.today });
  if (data.yesterday === "frozen" && !credited) return t("today.account.frozen");
  return null;
}

/** The badge: flame and number on the title line; the special line, when there is one, goes below. */
function StreakBadge({ data, bump }: { data: AccountStreakResponse; bump: boolean }) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const counted = useTodayCounted(data);
  const line = useStreakLine(data);
  const { current } = data;
  const credited = !!data.today_credited;
  return (
    <>
      <Link
        to="/statistics"
        className={styles.badge}
        data-lit={credited ? "1" : "0"}
        data-bump={bump ? "1" : "0"}
        aria-describedby={descriptionId}
        aria-label={`${t("today.account.panel")}: ${current} ${t("today.account.days", { count: current })}`}
      >
        <Flame className={styles.badgeMark} />
        <b className={styles.badgeCount}>{current}</b>
        <span id={descriptionId} className={styles.sr}>
          {line ?? counted.text}
        </span>
      </Link>
      {line ? (
        <p className={styles.line} aria-hidden="true">
          {line}
        </p>
      ) : null}
    </>
  );
}

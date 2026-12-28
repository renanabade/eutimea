import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { AccountStreakResponse } from "@/lib/completion";
import { useOverlayPresence } from "@/lib/overlayPresence";
import { FIRST_WEEK, Flame, StreakWeek } from "./AccountStreak";
import styles from "./streakCelebration.module.css";

const SEEN_KEY = "eut:streak-cheer";

/** Already celebrated this day on this device? Without storage, celebrates (and does not repeat in the session). */
function seenToday(day: string): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === day;
  } catch {
    return false;
  }
}
function markSeen(day: string) {
  try {
    localStorage.setItem(SEEN_KEY, day);
  } catch {
    /* no storage: this session only */
  }
}

/**
 * The flame screen (Energy, 2026-11-28): on the first check that makes the day count, the flame grows, the number
 * rises from yesterday to today and the week appears, once a day. Whoever turned off celebrations in Settings does
 * not see it. Closes on the button, on Esc or by tapping outside.
 */
export function StreakCelebration({ data, onClose }: { data: AccountStreakResponse; onClose: () => void }) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  // The number rises from yesterday to today, but never from zero: on the first day it starts at 1.
  const [shown, setShown] = useState(data.current > 1 ? data.current - 1 : data.current);
  // While the flame is on screen, notices that can wait (news) do not open over it.
  useOverlayPresence(data.current >= 1 && data.today_credited);

  useEffect(() => {
    if (data.today) markSeen(data.today);
    button.current?.focus();
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setShown(data.current), reduce ? 0 : 650);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [data.current, data.today, onClose]);

  const firstWeek = data.best <= FIRST_WEEK && data.current <= FIRST_WEEK;
  const line = firstWeek
    ? t(data.current === 1 ? "today.account.weekGoalFirst" : "today.account.weekGoalDay", { day: data.current })
    : t("streakCheer.keep");

  // Guard: without a counted day there is nothing to celebrate ("0 day streak" never appears).
  if (data.current < 1 || !data.today_credited) return null;

  // In the body: inside the page, Today's stacking left the bottom bar on top.
  return createPortal(
    <div className={styles.backdrop} onClick={onClose}>
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label={t("streakCheer.label")}
        onClick={(event) => event.stopPropagation()}
      >
        <span className={styles.flame} aria-hidden="true">
          <Flame className={styles.flameMark} />
        </span>
        <p className={styles.count} aria-live="polite">
          <b key={shown} className={styles.number}>
            {shown}
          </b>
        </p>
        <h2 className={styles.title}>{t("streakCheer.title", { count: data.current })}</h2>
        <StreakWeek data={data} className={styles.week} />
        <p className={styles.line}>{line}</p>
        <button ref={button} type="button" className="eut-btn-solid" onClick={onClose}>
          {t("streakCheer.continue")}
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** Decides whether the celebration opens now: the day has just started counting and has not been celebrated yet. */
export function shouldCelebrate(data: AccountStreakResponse): boolean {
  return !data.celebrations_hidden && !data.progress_hidden && !!data.today && !seenToday(data.today);
}

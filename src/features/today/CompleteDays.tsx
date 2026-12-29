// src/features/today/CompleteDays.tsx: today's Rhythm in the Rhythm header, in one line. The week in dots left this
// place in the 2026-11 redesign: the streak card already shows the week in Today. A complete day is a day on which
// everything the Rhythm had for it was checked. The number only goes up: the server stores each recognized day
// (rhythm_day_recognitions) and unchecking later or spending days idle takes nothing away. The week and the
// recognition come from GET /completion/rhythm-streak; today follows the local checks immediately, before sync. The
// total of complete days appears in the account streak panel (AccountStreak).

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useRhythmStreak } from "@/lib/completion";
import styles from "./completeDays.module.css";

/**
 * `dayProgress` (from the 2nd counted day on, R2-09): the line says "X of Y habits today" and gets the thin day bar
 * right below the header.
 */
export function CompleteDays({
  sourceId,
  done,
  total,
  dayProgress = false,
}: {
  sourceId: string;
  done: number;
  total: number;
  dayProgress?: boolean;
}) {
  const { t } = useTranslation();
  const { data, isError } = useRhythmStreak(sourceId);
  const [bump, setBump] = useState(false);
  const prevComplete = useRef<boolean | null>(null);

  const todayComplete = total > 0 && done >= total;
  const celebrate = !!data && !data.celebrations_hidden;

  useEffect(() => {
    if (!data) return;
    const was = prevComplete.current;
    prevComplete.current = todayComplete;
    if (was !== false || !todayComplete || !celebrate) return;
    setBump(true);
    const timer = window.setTimeout(() => setBump(false), 900);
    return () => window.clearTimeout(timer);
  }, [data, todayComplete, celebrate]);

  // The text comes from the Rhythm already on screen; the server read only says whether progress is hidden. Without
  // waiting for it, the line does not come in later and push the habit.
  if (isError || data?.progress_hidden) return null;

  return (
    <p
      className={styles.line}
      data-lit={todayComplete ? "1" : "0"}
      data-bump={bump ? "1" : "0"}
      data-start={total > 0 && done === 0 && !dayProgress ? "1" : undefined}
      title={t("today.complete.rule")}
    >
      <svg className={styles.mark} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M5.2 8.3l1.9 1.9 3.8-4" />
      </svg>
      {/* Only TODAY's Rhythm: the total of complete days lives in the streak panel, so the top of Today has a
         single number. */}
      {total === 0 ? (
        <span className={styles.label}>{t("today.complete.rest")}</span>
      ) : todayComplete ? (
        <span className={styles.label}>{t("today.complete.todayDone")}</span>
      ) : dayProgress ? (
        <span className={styles.label}>{t("today.dayProgress", { done, count: total })}</span>
      ) : done > 0 ? (
        <span className={styles.label}>{t("today.complete.partial", { done, total })}</span>
      ) : (
        <span className={styles.label}>{t("today.complete.start")}</span>
      )}
    </p>
  );
}

/** The thin day bar (3 px), below the Rhythm header. The text stays on the header line. */
export function DayProgressBar({ done, total }: { done: number; total: number }) {
  const { t } = useTranslation();
  if (total <= 0) return null;
  return (
    <span
      className={styles.dayBar}
      role="progressbar"
      aria-label={t("today.dayProgress", { done, count: total })}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={Math.min(done, total)}
    >
      <i style={{ width: `${Math.round((Math.min(done, total) / total) * 100)}%` }} />
    </span>
  );
}

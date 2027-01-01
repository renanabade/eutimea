import { useState } from "react";
// src/features/statistics/ProgressOverview.tsx: the top of Progress (ARCHITECTURE §13): the streak, the freezes,
// which act on their own, and the planned pause. XP, level, missions, weekly card and milestones were removed from
// the interface on 2026-12-27; the server keeps storing what each account earned.

import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAccountStreak, usePauseStreak, type AccountStreakResponse } from "@/lib/completion";
import { Flame, StreakWeek, useTodayCounted } from "@/features/today/AccountStreak";
import { addDays, dateFromIso, isoDay } from "@/lib/dates";
import { formatDayMonth } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { pauseCardMode, useProgressStage, type ProgressStage } from "@/lib/progressStage";
import { PremiumCard } from "@/features/premium/PremiumCard";
import { usePremiumModal } from "@/features/premium/PremiumModal";
import { useToday } from "@/lib/useToday";
import styles from "./progress.module.css";

const SNOW =
  "M12 2v20M3.3 7l17.4 10M3.3 17l17.4-10M9.5 4 12 6.5 14.5 4M9.5 20l2.5-2.5 2.5 2.5M4.3 10.4l3.4-.9-.9-3.4M19.7 13.6l-3.4.9.9 3.4M4.3 13.6l3.4.9-.9 3.4M19.7 10.4l-3.4-.9.9-3.4";

type Data = { data: AccountStreakResponse };

function Summary({ data }: Data) {
  const { t } = useTranslation();
  const counted = useTodayCounted(data);
  const { current, best, recovery } = data;
  const status = recovery
    ? t("today.account.recover", { streak: recovery.streak, done: recovery.done, needed: recovery.needed })
    : current === 0 && best > 0
      ? t("today.account.restart")
      : counted.text;
  return (
    <section
      className={styles.summary}
      data-lit={data.today_credited ? "1" : "0"}
      aria-label={t("today.account.panel")}
    >
      <span className={styles.flame}>
        <Flame className={styles.flameMark} />
      </span>
      <p className={styles.count}>
        <b>{current}</b> <span>{t("today.account.days", { count: current })}</span>
      </p>
      <StreakWeek data={data} className={styles.summaryWeek} />
      <p className={styles.status} data-lit={counted.lit ? "1" : undefined}>
        {status}
      </p>
      {(best > current || data.complete_days > 0) && (
        <p className={styles.meta}>
          {best > current && <span>{t("today.account.best", { count: best })}</span>}
          {data.complete_days > 0 && <span>{t("today.account.ritmoDays", { count: data.complete_days })}</span>}
        </p>
      )}
    </section>
  );
}

function Freezes({ data }: Data) {
  const { t } = useTranslation();
  const { available, cap } = data.freezes;
  return (
    <section className={styles.card} aria-labelledby="progress-freezes">
      <header className={styles.cardHead}>
        <h2 id="progress-freezes">{t("today.account.freezesShort", { count: available })}</h2>
        <span className={styles.cardCount}>
          {available}/{cap}
        </span>
      </header>
      <span className={styles.freezes} aria-hidden="true">
        {Array.from({ length: Math.max(cap, available) }, (_, index) => (
          <svg key={index} viewBox="0 0 24 24" data-on={index < available ? "1" : "0"}>
            <path d={SNOW} />
          </svg>
        ))}
      </span>
      <p className={styles.text}>
        {t("today.account.freezesHow")}
        {cap < 5 && (
          <>
            {" "}
            <Link to="/settings" hash="settings-plan">
              {t("today.account.freezesPremium", { days: data.pause?.limit ?? 14 })}
            </Link>
          </>
        )}
      </p>
    </section>
  );
}

/**
 * Planned pause without Premium: the same card, in preview, opening the plan right there (on the web the modal on
 * annual; in the app, the store purchase). Only from day 7 or with 5 days in a row.
 */
function PausePreview() {
  const { t } = useTranslation();
  const premium = usePremiumModal();
  return (
    <section className={styles.card} aria-labelledby="progress-pause">
      <header className={styles.cardHead}>
        <h2 id="progress-pause">{t("progress.pause.title")}</h2>
        <span className={styles.premiumBadge}>{t("progress.pause.badge")}</span>
      </header>
      <p className={styles.text}>{t("progress.pause.previewBody", { days: 14 })}</p>
      <button type="button" className="eut-btn-outline" onClick={premium.open}>
        {t("progress.pause.previewAction")}
      </button>
      {premium.modal}
    </section>
  );
}

/** Planned pause: travel or illness do not break the streak. */
function Pause({ data, stage }: Data & { stage: ProgressStage }) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const pause = usePauseStreak();
  const info = data.pause;
  // The Worker validates the pause in the account's time zone and accepts a start up to 60 days ahead.
  const today = useToday();
  const todayIso = isoDay(today);
  const lastStartIso = isoDay(addDays(today, 60));
  const [selectedStart, setSelectedStart] = useState<string | null>(null);
  const [days, setDays] = useState(3);
  const start = selectedStart && selectedStart >= todayIso && selectedStart <= lastStartIso ? selectedStart : todayIso;
  const mode = pauseCardMode(info, stage, data.current);
  if (!info || !mode) return null;
  if (mode === "preview") return <PausePreview />;
  const left = Math.max(0, info.limit - info.used);
  const last = info.days.at(-1);
  const until = last ? formatDayMonth(dateFromIso(last), i18n.language, temporal) : "";
  return (
    <section className={styles.card} aria-labelledby="progress-pause">
      <header className={styles.cardHead}>
        <h2 id="progress-pause">{t("progress.pause.title")}</h2>
        {mode === "full" && (
          <span className={styles.cardCount}>
            {info.used}/{info.limit}
          </span>
        )}
      </header>
      {last && (
        <>
          <p className={styles.strong}>{t("progress.pause.until", { date: until })}</p>
          <button
            type="button"
            className="eut-btn-outline"
            onClick={() => pause.mutate(null)}
            disabled={pause.isPending}
          >
            {t("progress.pause.end")}
          </button>
        </>
      )}
      {mode === "full" && !last && left > 0 && (
        <form
          className={styles.pauseForm}
          onSubmit={(event) => {
            event.preventDefault();
            pause.mutate({ start, days: Math.min(days, left) });
          }}
        >
          <p className={styles.text}>{t("progress.pause.how", { count: left })}</p>
          <label>
            {t("progress.pause.start")}
            <input
              type="date"
              value={start}
              min={todayIso}
              max={lastStartIso}
              onChange={(event) => setSelectedStart(event.target.value || null)}
            />
          </label>
          <label>
            {t("progress.pause.days")}
            <select value={Math.min(days, left)} onChange={(event) => setDays(Number(event.target.value))}>
              {Array.from({ length: left }, (_, index) => (
                <option key={index + 1} value={index + 1}>
                  {index + 1}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="eut-btn-outline" disabled={pause.isPending}>
            {t("progress.pause.confirm")}
          </button>
        </form>
      )}
      {mode === "full" && !last && left === 0 && <p className={styles.text}>{t("progress.pause.none")}</p>}
      {pause.isError && (
        <p className={styles.text} role="alert">
          {t("progress.pause.error")}
        </p>
      )}
    </section>
  );
}

/** Account with no check yet: streak 0, best 0, no XP nor Rhythm days. */
export function progressIsBlank(data: AccountStreakResponse | undefined): boolean {
  return (
    !!data &&
    !data.progress_hidden &&
    data.current === 0 &&
    data.best === 0 &&
    data.complete_days === 0 &&
    data.level.xp === 0
  );
}

function FirstMark() {
  const { t } = useTranslation();
  return (
    <section className={styles.starter} aria-labelledby="progress-starter">
      <h2 id="progress-starter">{t("progress.starterTitle")}</h2>
      <p>{t("progress.starterBody")}</p>
      <Link to="/" className="eut-btn-solid">
        {t("progress.starterAction")}
      </Link>
    </section>
  );
}

export function ProgressOverview() {
  const { t } = useTranslation();
  const { data } = useAccountStreak();
  const stage = useProgressStage(data);
  if (!data || data.progress_hidden || !stage) return null;
  // Before the first check only the start matters: a zero, freeze and pause say nothing yet.
  if (progressIsBlank(data))
    return (
      <div className={styles.overview}>
        <FirstMark />
      </div>
    );
  return (
    <div className={styles.overview}>
      <Summary data={data} />
      <div className={styles.grid}>
        <Freezes data={data} />
        <Pause data={data} stage={stage} />
      </div>
      <details className={styles.how}>
        <summary>{t("progress.how")}</summary>
        <p>{t("today.account.rule")}</p>
      </details>
      {/* One invitation per screen, and only on a living streak: never at the moment of a loss. */}
      {data.current > 0 && !data.recovery && pauseCardMode(data.pause, stage, data.current) !== "preview" && (
        <PremiumCard />
      )}
    </div>
  );
}

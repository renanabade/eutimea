import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { isoDate } from "@shared/occurrence";
import type { SourceWithItems } from "@/lib/sources";
import { useAccountTemporal } from "@/lib/useTemporal";
import { formatCalendarDay } from "@/lib/temporal";
import { nextRhythmPractice } from "./nextRhythmPractice";
import styles from "./rhythmNextPractice.module.css";
import { useOnboardingAction } from "@/features/onboarding/actionContext";

export function RhythmNextPractice({
  source,
  today,
  doneKeys,
  showTodayLink = false,
}: {
  source: SourceWithItems;
  today: Date;
  doneKeys?: ReadonlySet<string>;
  showTodayLink?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const onboardingAction = useOnboardingAction();
  const next = nextRhythmPractice(source, source.items, today, doneKeys);
  const date =
    next &&
    (isoDate(next.date) === isoDate(today) ? t("nav.today") : formatCalendarDay(next.date, i18n.language, temporal));
  return (
    <div className={styles.next}>
      <p>{next ? t("rhythm.nextPractice", { date }) : t("rhythm.noPractice")}</p>
      {next && <p className={styles.habits}>{next.lines.map((line) => line.title).join(" · ")}</p>}
      {showTodayLink && !onboardingAction && (
        <Link to="/" className={styles.link}>
          {t("rhythm.goToday")} <span aria-hidden="true">→</span>
        </Link>
      )}
    </div>
  );
}

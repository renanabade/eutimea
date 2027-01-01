// src/features/today/EmptyToday.tsx: Today's empty state. No sources → the first steps (Rhythm, task, appointment),
// dismissible: nothing is mandatory. With sources but nothing today, or with the first steps dismissed → anti-toxic
// message.

import { ReformNotice } from "./ReformNotice";
import { WhatsNewNotice } from "./WhatsNewNotice";
import { useTranslation } from "react-i18next";
import { formatTodayDate } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useToday } from "@/lib/useToday";
import { ShareRequests } from "@/features/share/ShareRequests";
import { StartPath } from "./StartPath";
import styles from "./today.module.css";

export function EmptyToday({ hasSources, children }: { hasSources: boolean; children?: React.ReactNode }) {
  const { t, i18n } = useTranslation();
  const today = useToday();
  const dateCaption = formatTodayDate(today, i18n.language, useAccountTemporal());
  // Account with nothing: the first steps, or (dismissed) the proposal with the path to the first habit.
  const showStart = !hasSources;

  return (
    <section className={`${styles.page} eut-today eut-today--empty`}>
      <header className="eut-hero eut-hero--empty">
        <div className="eut-hero-titles">
          <h1 className="eut-hero-headline eut-type-page-title">{t("today.title")}</h1>
          <p className="eut-hero-caption">{dateCaption}</p>
        </div>
        {!showStart && <p className="eut-hero-caption eut-hero-caption--empty">{t("today.empty")}</p>}
      </header>
      <ReformNotice />
      {/* In the empty Today, the news does not open (only records the milestone of new accounts). */}
      <WhatsNewNotice hasRhythmItem={false} />
      {showStart && <StartPath />}
      <ShareRequests />
      {children}
    </section>
  );
}

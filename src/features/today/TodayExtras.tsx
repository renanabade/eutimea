// src/features/today/TodayExtras.tsx: Today cards with nothing to check: the Note (a fixed reminder) and NOW (pick
// something to do when you are stuck). Turned on and off in Cards.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { sourceColor, type SourceWithItems } from "@/lib/sources";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { SourceIcon } from "@/components/SourceIcon";
import { TodayCardMenu } from "./TodayCardMenu";
import styles from "./today.module.css";

function Head({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  return (
    <div className="eut-source-head">
      <span className="eut-source-icon" style={{ color: sourceColor(source) }} aria-hidden="true">
        <SourceIcon type={source.type} size={16} />
      </span>
      <span className="eut-source-title" role="heading" aria-level={3}>
        {displaySourceTitle(source, t)}
      </span>
      <TodayCardMenu source={source} />
    </div>
  );
}

export function NoteTodayCard({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const note = source.items[0];
  const body = String((note?.payload?.body as string | undefined) ?? note?.title ?? "").trim();
  return (
    <article className="eut-source-card">
      <Head source={source} />
      <Link to="/source/$sourceId" params={{ sourceId: source.id }} className={styles.extraLink}>
        <p className={body ? styles.noteBody : styles.extraText}>{body || t("cards.note.empty")}</p>
      </Link>
    </article>
  );
}

export function NowTodayCard({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  return (
    <article className="eut-source-card">
      <Head source={source} />
      <p className={styles.extraText}>{t("cards.now.body")}</p>
      <Link to="/now" className={`eut-btn-outline ${styles.extraAction}`}>
        {t("cards.now.action")}
      </Link>
    </article>
  );
}

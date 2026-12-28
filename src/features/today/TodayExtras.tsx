// src/features/today/TodayExtras.tsx — cartões do Hoje que não têm o que marcar: a Nota (um
// lembrete fixo) e o Agora (sortear o que fazer quando se trava). Ligam e desligam em Cartões.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { sourceColor, type SourceWithItems } from "@/lib/sources";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { SourceIcon } from "@/components/SourceIcon";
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
    </div>
  );
}

export function NoteTodayCard({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const note = source.items[0];
  const body = String((note?.payload?.body as string | undefined) ?? note?.title ?? "").trim();
  return (
    <article className="eut-source-card">
      <Link to="/source/$sourceId" params={{ sourceId: source.id }} className={styles.extraLink}>
        <Head source={source} />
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

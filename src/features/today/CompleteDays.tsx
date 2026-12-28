// src/features/today/CompleteDays.tsx — o Ritmo de hoje no cabeçalho do Ritmo, numa linha. A semana
// em pontos saiu daqui na reforma de 2026-11: o cartão da sequência já mostra a semana no Hoje.
// Um dia completo é um dia em que tudo o que o Ritmo tinha para ele foi marcado. O número só sobe:
// o servidor guarda cada dia reconhecido (rhythm_day_recognitions) e desmarcar depois ou passar
// dias parado não tira nada. A semana e o reconhecimento vêm de GET /completion/rhythm-streak;
// o dia de hoje acompanha as marcas locais na hora, antes da sincronização. O total de dias
// completos aparece no painel da sequência da conta (AccountStreak).

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useRhythmStreak } from "@/lib/completion";
import styles from "./completeDays.module.css";

/** `dayProgress` (a partir do 2º dia contado, R2-09): a linha diz "X de Y hábitos hoje" e ganha a
 *  barra fina do dia logo abaixo do cabeçalho. */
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

  // O texto vem do Ritmo já na tela; a leitura do servidor só diz se o progresso está oculto. Sem
  // esperar por ela, a linha não entra depois empurrando o hábito.
  if (isError || data?.progress_hidden) return null;

  return (
    <p
      className={styles.line}
      data-lit={todayComplete ? "1" : "0"}
      data-bump={bump ? "1" : "0"}
      title={t("today.complete.rule")}
    >
      <svg className={styles.mark} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M5.2 8.3l1.9 1.9 3.8-4" />
      </svg>
      {/* Só o Ritmo de HOJE: o total de dias completos mora no painel da sequência, para o topo do
          Hoje ter um número só. */}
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

/** A barra fina do dia (3 px), embaixo do cabeçalho do Ritmo. O texto fica na linha do cabeçalho. */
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

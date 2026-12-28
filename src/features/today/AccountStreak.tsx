// src/features/today/AccountStreak.tsx — a sequência da conta no Hoje (ARCHITECTURE §13).
// No Hoje é um selo na linha do título: a chama e o número, apagada até o dia contar. Tocar abre o
// Progresso, onde ficam a semana, os congelamentos e a pausa (ProgressOverview).
// Uma linha curta embaixo do título só aparece quando há algo a dizer (recuperação, primeira
// semana, marco do dia). Número e regra vêm do servidor.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAccountStreak, type AccountStreakResponse } from "@/lib/completion";
import styles from "./accountStreak.module.css";
import { shouldCelebrate, StreakCelebration } from "./StreakCelebration";

const FLAME =
  "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z";
/** A meta visível da primeira semana (docs/ARCHITECTURE.md §13). */
export const FIRST_WEEK = 7;
/** Ordem de leitura do que contou hoje: o Ritmo primeiro, como no Hoje. */
const KINDS = ["rhythm", "workout", "reading", "tasks", "cycle", "planner", "list", "reading_list"] as const;

export function Flame({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d={FLAME} />
    </svg>
  );
}

/** O que contou hoje, em palavras; sem nada contado, o que falta para contar. */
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

/** A semana da sequência: um ponto por dia, com o estado dito para leitor de tela. */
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
      // Desmarcou (ou desligou as comemorações) com a tela da chama aberta: ela fecha na hora, sem
      // passar por "sequência de 0 dia".
      setBump(false);
      setCheer(false);
      return;
    }
    if (was !== false) return;
    setBump(true);
    let alive = true;
    const timer = window.setTimeout(() => setBump(false), 900);
    // A tela da chama entra depois do pulo do círculo marcado, uma vez por dia, já com a semana
    // lida do servidor: o cache podia ser de antes da primeira prática e mostrar dias de descanso
    // como "não contou".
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

  // Enquanto a sequência carrega, quem já tem prática vê o lugar do cartão reservado: sem isso o
  // cartão entrava depois e empurrava o hábito para baixo bem na hora do toque. Erro não fica
  // fingindo carregamento.
  if (!data) return hasPractice && !isError ? <StreakPlaceholder /> : null;
  if (data.progress_hidden) return null;
  // Conta que ainda não tem nada para marcar: o primeiro hábito é o assunto, não um zero.
  if (!hasPractice && data.current === 0 && data.best === 0) return null;
  return (
    <>
      <StreakBadge data={data} bump={bump} />
      {cheer && data.today_credited && data.current >= 1 && <StreakCelebration data={data} onClose={closeCheer} />}
    </>
  );
}

/** O lugar do selo, sem conteúdo, enquanto a sequência não chegou. */
function StreakPlaceholder() {
  return (
    <span className={styles.badge} data-loading="1" aria-hidden="true">
      <i className={styles.ghostBadge} />
    </span>
  );
}

/** A linha que vale a pena dizer hoje; sem nada especial, nenhuma (o selo já diz o número). */
function useStreakLine(data: AccountStreakResponse): string | null {
  const { t } = useTranslation();
  const { current, best, recovery } = data;
  const credited = !!data.today_credited;
  // A primeira semana tem um alvo só: 7 dias seguidos. Enquanto a conta nunca chegou lá, a linha
  // conta "dia N de 7" (uma marca por dia basta). Se a sequência cai antes, recomeça no dia 1 sem
  // comentar a queda.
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
  // Marco só no dia em que acontece, e com o dia já contado.
  if (credited && data.milestones.today === current && !data.celebrations_hidden)
    return t("today.account.milestoneToday", { days: data.milestones.today });
  if (data.yesterday === "frozen" && !credited) return t("today.account.frozen");
  return null;
}

/** O selo: chama e número na linha do título; a linha especial, quando há, vai embaixo. */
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

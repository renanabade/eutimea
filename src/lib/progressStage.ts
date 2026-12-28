// src/lib/progressStage.ts — ESTÁGIO DO PROGRESSO NA PRIMEIRA SEMANA (R2-09). Em vez de esconder
// nível, missões e estatísticas por 7 dias, o Progresso abre aos poucos, contado pelos dias em que a
// conta contou (seguidos ou não):
//
//   • day1: até 1 dia contado. Nível e XP já aparecem; uma missão de boas-vindas.
//   • day2: 2 dias. Uma missão do dia e a barra do dia no Ritmo do Hoje.
//   • day3: de 3 a 6 dias. As 3 missões, o cartão da semana, os marcos e o convite de amigo.
//   • graduated: 7 dias contados, ou 7 dias de conta com pelo menos 3 contados (a regra antiga,
//     para nenhuma conta já aberta voltar atrás).
import { useAuth } from "./auth";
import type { AccountStreakResponse } from "./completion";

export type ProgressStage = "day1" | "day2" | "day3" | "graduated";

const GRADUATE_DAYS = 7;
const GRADUATE_ACCOUNT_DAYS = 7;
const GRADUATE_ACCOUNT_MARKS = 3;

export function progressStage(countedDays: number, accountAgeDays: number): ProgressStage {
  if (
    countedDays >= GRADUATE_DAYS ||
    (accountAgeDays >= GRADUATE_ACCOUNT_DAYS && countedDays >= GRADUATE_ACCOUNT_MARKS)
  )
    return "graduated";
  if (countedDays >= 3) return "day3";
  if (countedDays === 2) return "day2";
  return "day1";
}

/** Dias corridos desde a criação da conta; 0 quando a data não vem ou não é válida. */
export function accountAgeDays(createdAt: string | undefined | null, now = Date.now()): number {
  if (!createdAt) return 0;
  const created = new Date(
    /[zZ]|[+-]\d{2}:\d{2}$/.test(createdAt) ? createdAt : `${createdAt.replace(" ", "T")}Z`,
  ).getTime();
  return Number.isNaN(created) ? 0 : Math.max(0, (now - created) / 86_400_000);
}

/** O estágio da conta a partir da resposta da sequência. Servidor antigo sem `credited_days`: vale a
 *  melhor sequência; quem já fez 7 seguidos está graduado. */
export function stageFromStreak(
  data: AccountStreakResponse,
  createdAt: string | undefined | null,
  now = Date.now(),
): ProgressStage {
  if (data.best >= GRADUATE_DAYS) return "graduated";
  return progressStage(data.credited_days ?? data.best, accountAgeDays(createdAt, now));
}

export function useProgressStage(data: AccountStreakResponse | undefined): ProgressStage | null {
  const { data: user } = useAuth();
  return data ? stageFromStreak(data, user?.created_at) : null;
}

/** Quem vê o cartão da pausa planejada: Premium (completo), quem tem uma pausa ativa herdada de
 *  quando era Premium (só para encerrar, R2-34) e, em prévia, a conta grátis graduada ou com 5 dias
 *  seguidos. Nos outros casos o cartão não aparece. */
export function pauseCardMode(
  pause: AccountStreakResponse["pause"],
  stage: ProgressStage,
  current: number,
): "full" | "active" | "preview" | null {
  if (!pause) return null;
  if (pause.allowed) return "full";
  if (pause.days.length > 0) return "active";
  return stage === "graduated" || current >= 5 ? "preview" : null;
}

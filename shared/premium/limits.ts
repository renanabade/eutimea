// shared/premium/limits.ts — a prévia gratuita de cada recurso Premium (#90 A7, absorve o #48).
//
// Sem Premium, cada recurso mostra uma fatia real da própria conta, nunca dado de exemplo. O limite
// vale no servidor (rotas e pull do sync); o cliente usa as mesmas funções só para desenhar e para
// mostrar o convite de upgrade quando a pessoa chega na borda. Nada é apagado: perder o Premium só
// estreita a janela, e assiná-lo de novo devolve tudo.
import { addDays } from "../statistics";

/** Estatísticas: os últimos 7 dias, contando hoje. */
export const FREE_STATISTICS_DAYS = 7;

/** Janela móvel das Estatísticas sem Premium, terminando em `today` (dia local da conta). */
export function statisticsPreviewRange(today: string): { start: string; end: string } {
  return { start: addDays(today, -(FREE_STATISTICS_DAYS - 1)), end: today };
}

/** Histórico do concluído: a mesma janela das Estatísticas. */
export const FREE_HISTORY_DAYS = FREE_STATISTICS_DAYS;

/** Primeiro dia (local da conta) de uma janela de `days` dias terminando em `today`. */
export function historyWindowStart(today: string, days: number): string {
  return addDays(today, -(Math.max(1, days) - 1));
}

/** Financeiro: só o mês corrente (`YYYY-MM`) no fuso da conta. */
export function financePreviewMonth(today: string): string {
  return today.slice(0, 7);
}

/** Primeiro dia do mês da prévia e o primeiro do mês seguinte (comparar com `<`). */
export function financePreviewBounds(today: string): { start: string; end: string } {
  const month = financePreviewMonth(today);
  const [year, value] = month.split("-").map(Number) as [number, number];
  const next = value >= 12 ? `${year + 1}-01` : `${year}-${String(value + 1).padStart(2, "0")}`;
  return { start: `${month}-01`, end: `${next}-01` };
}

/** Um dia (`YYYY-MM-DD`) cabe na prévia do Financeiro. */
export function financeDayInPreview(day: string, today: string): boolean {
  const { start, end } = financePreviewBounds(today);
  return day >= start && day < end;
}

/** Escopo da réplica do Financeiro: muda quando o plano ou o mês da prévia mudam. */
export type FinanceScope = "full" | `month:${string}`;
export function financeScope(premium: boolean, today: string): FinanceScope {
  return premium ? "full" : `month:${financePreviewMonth(today)}`;
}

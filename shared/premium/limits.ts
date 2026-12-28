// shared/premium/limits.ts: the free preview of each Premium feature (#90 A7, absorbs #48).
//
// Without Premium, each feature shows a real slice of the account itself, never sample data. The limit
// applies on the server (routes and sync pull); the client uses the same functions only to draw and to
// show the upgrade invitation when the person reaches the edge. Nothing is deleted: losing Premium only
// narrows the window, and subscribing again brings everything back.
import { addDays } from "../statistics";

/** Statistics: the last 7 days, counting today. */
export const FREE_STATISTICS_DAYS = 7;

/** Rolling Statistics window without Premium, ending on `today` (account local day). */
export function statisticsPreviewRange(today: string): { start: string; end: string } {
  return { start: addDays(today, -(FREE_STATISTICS_DAYS - 1)), end: today };
}

/** Completed history: the same window as Statistics. */
export const FREE_HISTORY_DAYS = FREE_STATISTICS_DAYS;

/** First day (account local) of a window of `days` days ending on `today`. */
export function historyWindowStart(today: string, days: number): string {
  return addDays(today, -(Math.max(1, days) - 1));
}

/** Finance: only the current month (`YYYY-MM`) in the account's time zone. */
export function financePreviewMonth(today: string): string {
  return today.slice(0, 7);
}

/** First day of the preview month and first day of the following month (compare with `<`). */
export function financePreviewBounds(today: string): { start: string; end: string } {
  const month = financePreviewMonth(today);
  const [year, value] = month.split("-").map(Number) as [number, number];
  const next = value >= 12 ? `${year + 1}-01` : `${year}-${String(value + 1).padStart(2, "0")}`;
  return { start: `${month}-01`, end: `${next}-01` };
}

/** A day (`YYYY-MM-DD`) fits in the Finance preview. */
export function financeDayInPreview(day: string, today: string): boolean {
  const { start, end } = financePreviewBounds(today);
  return day >= start && day < end;
}

/** Finance replica scope: changes when the plan or the preview month changes. */
export type FinanceScope = "full" | `month:${string}`;
export function financeScope(premium: boolean, today: string): FinanceScope {
  return premium ? "full" : `month:${financePreviewMonth(today)}`;
}

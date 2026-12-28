// Grouping of History by the ACCOUNT day (same time zone as Today), not the device's.
import { isoDayInTimeZone } from "@/lib/useToday";

/** Server instant: SQLite "YYYY-MM-DD HH:MM:SS" is UTC, as is an ISO with Z. */
function instant(value: string): Date {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

function shift(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

/** Entries grouped by the account local day, from most recent to oldest. */
export function groupHistoryByDay<T extends { completed_at: string }>(
  entries: readonly T[],
  timeZone: string | undefined,
): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const entry of entries) {
    const day = isoDayInTimeZone(instant(entry.completed_at), timeZone);
    const list = map.get(day) ?? [];
    list.push(entry);
    map.set(day, list);
  }
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

/** "Hoje" and "Ontem" by the account day; another day keeps the full written date. */
export function relativeHistoryDay(day: string, today: string): "today" | "yesterday" | null {
  if (day === today) return "today";
  if (day === shift(today, -1)) return "yesterday";
  return null;
}

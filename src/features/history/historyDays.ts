// Agrupamento do Histórico pelo dia da CONTA (o mesmo fuso do Hoje), não pelo do aparelho.
import { isoDayInTimeZone } from "@/lib/useToday";

/** Instante do servidor: "YYYY-MM-DD HH:MM:SS" do SQLite é UTC, assim como um ISO com Z. */
function instant(value: string): Date {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

function shift(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

/** Entradas agrupadas pelo dia local da conta, do mais recente para o mais antigo. */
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

/** "Hoje" e "Ontem" pelo dia da conta; outro dia fica com a data por extenso. */
export function relativeHistoryDay(day: string, today: string): "today" | "yesterday" | null {
  if (day === today) return "today";
  if (day === shift(today, -1)) return "yesterday";
  return null;
}

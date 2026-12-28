import { isoDate } from "@shared/occurrence";
import { isoDayInTimeZone } from "@/lib/useToday";

/** Dia local (YYYY-MM-DD) em que a conta foi criada: antes dele nada estava previsto, então a
 *  revisão de semanas não conta esses dias como práticas perdidas. Vazio quando desconhecido. */
export function accountStartDay(createdAt: string | null | undefined, timeZone?: string): string {
  if (!createdAt) return "";
  const instant = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(createdAt) ? createdAt : createdAt.replace(" ", "T") + "Z");
  if (Number.isNaN(instant.getTime())) return "";
  return timeZone ? isoDayInTimeZone(instant, timeZone) : isoDate(instant);
}

/** Um dia da grade do Ritmo aceita marca: nem futuro, nem de antes de a conta existir (no fuso da
 *  conta). O servidor recusa os dois; a grade nem oferece. */
export function rhythmDayMarkable(day: string, today: string, accountStart: string): boolean {
  return day <= today && (!accountStart || day >= accountStart);
}

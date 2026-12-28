// shared/eventTime.ts — a semântica de um evento com horário que atravessa a meia-noite.
//
// O eutimea guarda evento como TEMPO DE PAREDE: uma data (`date`) mais `start_time` e `end_time`
// (CONTRACTS §7). Não existe coluna de data-fim, e isso não é falta: com um dia só de referência,
// `end_time < start_time` JÁ significa "terminou no dia seguinte", e a duração máxima
// representável fica automaticamente abaixo de 24h. Nada de migration pra isso.
//
// Antes, o app recusava esse evento em três camadas de uma vez: o zod rejeitava
// `end_time <= start_time`, o pull do Google descartava a hora de fim quando ela caía no dia
// seguinte, e o import de ICS marcava a linha como `multi_day` e pulava. Era coerente, mas
// recusava algo que a RFC 5545 §3.6.1 considera perfeitamente legal — ela só exige que o fim
// seja posterior ao início NO INSTANTE, nunca na mesma data. Plantão, virada de ano e show que
// acaba 00:30 existem.
//
// A chave de ocorrência continua sendo a do DIA DO INÍCIO (decisão de 2026-08-14): o
// CONTRACTS §3 amarra `occurrenceKey` a uma data só, e um evento de quinta 23:00 é um
// compromisso "de quinta à noite" pra qualquer pessoa que o tenha marcado.

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` + N dias, sem passar por fuso nenhum (é aritmética de calendário, não de tempo). */
export function addIsoDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const out = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return `${out.getUTCFullYear()}-${pad(out.getUTCMonth() + 1)}-${pad(out.getUTCDate())}`;
}

/**
 * O evento atravessa a meia-noite? Só é verdade com os dois horários presentes e o fim ESTRITAMENTE
 * menor que o início. Igual não atravessa: é duração zero, e isso segue recusado na entrada.
 */
export function crossesMidnight(startTime: string | null | undefined, endTime: string | null | undefined): boolean {
  return !!startTime && !!endTime && endTime < startTime;
}

/** A data em que o evento REALMENTE termina — a mesma, ou a seguinte quando atravessa. */
export function endDateOf(
  date: string,
  startTime: string | null | undefined,
  endTime: string | null | undefined,
): string {
  return crossesMidnight(startTime, endTime) ? addIsoDays(date, 1) : date;
}

/** Duração zero: único caso que continua inválido num evento com começo e fim. */
export function isEmptyRange(startTime: string | null | undefined, endTime: string | null | undefined): boolean {
  return !!startTime && !!endTime && endTime === startTime;
}

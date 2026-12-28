// shared/reminder.ts — QUANDO um lembrete de evento vence. Puro, sem worker, sem e-mail.
//
// O pedido (2026-08-05): "seria daora marcar um item como importante no calendário e receber
// notificação no e-mail... no dia manda um e-mail pro usuário... não sei se uma frequência de
// aviso também seria bom, 2 dias antes avisar e etc".
//
// A decisão de produto: UM lembrete por evento, escolhido por quem usa. Um evento marcado que
// avisa uma vez é serviço; três avisos é ansiedade — e "avisar de novo, e de novo" é a porta de
// entrada do app que cutuca, que este não é. O
// formato guarda espaço pra mais de um no futuro sem quebrar dado: a antecedência é um número
// de dias, igual ao TRIGGER do VALARM (RFC 5545), então virar uma lista é aditivo.
//
// A régua de tempo é a mesma da Agenda (CONTRACTS §7): tudo aqui é TEMPO DE PAREDE LOCAL
// ('YYYY-MM-DD'), nunca instante UTC. Quem decide que dia é "hoje" pra uma conta é o
// users.time_zone — este módulo só recebe o dia já resolvido.

/** Antecedências oferecidas. 0 = no dia; 1 = um dia antes; 2 = dois dias antes. */
export const REMIND_CHOICES = [0, 1, 2] as const;
export type RemindDays = (typeof REMIND_CHOICES)[number];

/** Aceita só o que a UI oferece; qualquer outra coisa (lixo, negativo, 7) = sem lembrete. */
export function parseRemindDays(v: unknown): RemindDays | null {
  if (typeof v !== "number" || !Number.isInteger(v)) return null;
  return (REMIND_CHOICES as readonly number[]).includes(v) ? (v as RemindDays) : null;
}

/** Soma dias a um 'YYYY-MM-DD' em UTC — imune a horário de verão (mesma técnica do when.ts). */
export function shiftDay(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return "";
  return new Date(Date.UTC(y, m - 1, d) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * O dia em que o lembrete de uma ocorrência deve sair.
 * Ocorrência 2026-08-10 com `remind_days` 2 → avisa em 2026-08-08.
 */
export function reminderDay(occurrenceDate: string, remindDays: RemindDays): string {
  return shiftDay(occurrenceDate, -remindDays);
}

/**
 * A JANELA de ocorrências que interessa pra um dia de disparo: nenhum evento além de
 * `hoje + maior antecedência` pode vencer hoje. Serve pro cron expandir só o necessário em vez
 * de varrer a agenda inteira.
 */
export function reminderWindow(today: string): { from: string; to: string } {
  return { from: today, to: shiftDay(today, Math.max(...REMIND_CHOICES)) };
}

export interface DueInput {
  /** ocorrências já expandidas (CONTRACTS §7: expandidas em memória, nunca gravadas) */
  occurrences: readonly string[];
  remindDays: RemindDays;
}

/**
 * Quais ocorrências deste evento vencem HOJE. Devolve as datas das ocorrências (não do disparo)
 * porque é isso que o e-mail conta e o que a tabela de idempotência guarda.
 *
 * Passado nunca avisa: uma ocorrência que já foi não vira e-mail atrasado. Um evento criado
 * depois da hora do disparo simplesmente perde aquele dia — melhor calar do que chegar tarde
 * cobrando algo que já passou.
 */
export function dueOccurrences(today: string, { occurrences, remindDays }: DueInput): string[] {
  return occurrences.filter((occ) => occ >= today && reminderDay(occ, remindDays) === today);
}

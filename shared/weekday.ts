// shared/weekday.ts — O DIA DA SEMANA NA FRONTEIRA COM O MODELO.
//
// Internamente o eutimea usa 0=domingo … 6=sábado (payload.dow do Ritmo, slot.weekday da Grade e
// do Estudos, e o `getDay()` do JS que a UI inteira consome). Isso é contrato de banco e não muda.
//
// O que muda é a BORDA: um contrato numérico ambíguo fez o modelo deslocar a grade inteira em um
// dia — segunda virava domingo, terça virava segunda — porque "1 = segunda" é uma convenção tão
// comum quanto "0 = segunda", e um LLM não tem como saber qual das duas está do outro lado. Nomes
// não têm essa ambiguidade: `monday` é segunda em qualquer convenção.
//
// A regra, em uma linha: o modelo escreve NOME, o Worker converte para número. Nenhuma capability
// nova pode voltar a pedir um índice cru ao modelo.

export const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type WeekdayName = (typeof WEEKDAY_NAMES)[number];

const INDEX_BY_NAME = new Map<string, number>(WEEKDAY_NAMES.map((name, index) => [name, index]));

export function isWeekdayName(value: unknown): value is WeekdayName {
  return typeof value === "string" && INDEX_BY_NAME.has(value);
}

/** Nome → índice interno. Um número já interno passa direto: a conversão é idempotente de
 *  propósito, para que o mesmo schema aceite o contrato novo e o histórico de testes numérico. */
export function weekdayIndex(value: WeekdayName | number): number {
  if (typeof value === "number") return value;
  const index = INDEX_BY_NAME.get(value);
  if (index === undefined) throw new Error(`invalid_weekday:${value}`);
  return index;
}

export function weekdayName(index: number): WeekdayName {
  const name = WEEKDAY_NAMES[index];
  if (!name) throw new Error(`invalid_weekday_index:${index}`);
  return name;
}

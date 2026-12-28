// shared/occurrence.ts — granularidade da chave de ocorrência (CONTRACTS.md §3–4).
//
// A granularidade vive em sources.config_json.occurrence_granularity e decide como o
// occurrenceKey é derivado. RESET É DERIVADO DA CHAVE: nunca apagamos histórico — uma
// segunda nova gera uma chave nova que ainda não tem linha → renderiza desmarcado.
//
// Datas aqui são SEMPRE 'YYYY-MM-DD' em horário local do usuário. Não usamos Date.toISOString()
// (que é UTC e causa o bug clássico de "vira o dia à meia-noite errada").

export type OccurrenceGranularity = "date" | "week" | "identity";

/** 'YYYY-MM-DD' no fuso local — a representação canônica de um dia no app. */
export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Constrói um Date local a partir de 'YYYY-MM-DD' (meio-dia para fugir de DST nas bordas). */
export function fromIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 12, 0, 0, 0);
}

/** 0=domingo … 6=sábado, igual a Date.getDay(). É o "dow N" das chaves de semana. */
export function dayOfWeek(d: Date): number {
  return d.getDay();
}

/** A segunda-feira (ISO) da semana que contém `d`. Segunda é o pivô do reset semanal. */
export function mondayOf(d: Date): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
  const dow = copy.getDay(); // 0=dom
  const diffToMonday = (dow + 6) % 7; // dom→6, seg→0, ter→1...
  copy.setDate(copy.getDate() - diffToMonday);
  return isoDate(copy);
}

// --- occurrenceKey por granularidade -------------------------------------------------

/** granularidade `date`: marca um dia específico (lista do dia, ciclo, planner). */
export function dateOccurrenceKey(d: Date): string {
  return isoDate(d);
}

/**
 * granularidade `week`: ritmo semanal. A chave embute a segunda + o dia-da-semana do slot,
 * então toda segunda gera um novo namespace de chaves → reset automático (CONTRACTS §3–4).
 */
export function weekOccurrenceKey(d: Date, dow: number = d.getDay()): string {
  return `week-${mondayOf(d)}-dow-${dow}`;
}

/** granularidade `identity`: item permanente (livro, âncora). Chave estável p/ sempre. */
export function identityOccurrenceKey(itemId: string): string {
  return itemId;
}

/** Despacho genérico usado pelos motores e pelo Today. */
export function occurrenceKey(
  granularity: OccurrenceGranularity,
  opts: { date?: Date; dow?: number; itemId?: string },
): string {
  switch (granularity) {
    case "date":
      return dateOccurrenceKey(opts.date ?? new Date());
    case "week":
      return weekOccurrenceKey(opts.date ?? new Date(), opts.dow);
    case "identity":
      if (!opts.itemId) throw new Error("granularidade 'identity' exige itemId");
      return identityOccurrenceKey(opts.itemId);
  }
}

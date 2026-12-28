// shared/occurrence.ts: granularity of the occurrence key (CONTRACTS.md §3–4).
//
// Granularity lives in sources.config_json.occurrence_granularity and decides how the
// occurrenceKey is derived. RESET IS DERIVED FROM THE KEY: we never delete history. A new
// Monday produces a new key with no row yet → renders unchecked.
//
// Dates here are ALWAYS 'YYYY-MM-DD' in the user's local time. We do not use Date.toISOString()
// (which is UTC and causes the classic bug of "the day rolls over at the wrong midnight").

export type OccurrenceGranularity = "date" | "week" | "identity";

/** 'YYYY-MM-DD' in the local time zone: the canonical representation of a day in the app. */
export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Builds a local Date from 'YYYY-MM-DD' (noon to avoid DST at the edges). */
export function fromIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 12, 0, 0, 0);
}

/** 0=Sunday … 6=Saturday, same as Date.getDay(). It is the "dow N" of the week keys. */
export function dayOfWeek(d: Date): number {
  return d.getDay();
}

/** The (ISO) Monday of the week containing `d`. Monday is the pivot of the weekly reset. */
export function mondayOf(d: Date): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
  const dow = copy.getDay(); // 0=dom
  const diffToMonday = (dow + 6) % 7; // Sun→6, Mon→0, Tue→1...
  copy.setDate(copy.getDate() - diffToMonday);
  return isoDate(copy);
}

// --- occurrenceKey by granularity ---

/** `date` granularity: checks a specific day (day list, cycle, planner). */
export function dateOccurrenceKey(d: Date): string {
  return isoDate(d);
}

/**
 * `week` granularity: weekly rhythm. The key embeds the Monday + the slot's weekday,
 * so every Monday creates a new key namespace → automatic reset (CONTRACTS §3–4).
 */
export function weekOccurrenceKey(d: Date, dow: number = d.getDay()): string {
  return `week-${mondayOf(d)}-dow-${dow}`;
}

/** `identity` granularity: permanent item (book, anchor). Stable key forever. */
export function identityOccurrenceKey(itemId: string): string {
  return itemId;
}

/** Generic dispatch used by the engines and by Today. */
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

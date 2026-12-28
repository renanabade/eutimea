// src/features/tasks/when.ts: a task's "when". PURE logic (no React, no i18n), so it can be tested outside the
// component. The board stores the date in `payload.date` ('YYYY-MM-DD', local): an OPTIONAL, additive field,
// without a migration (same convention as the planner, whose items already use payload.date). No date is still the
// normal state: the board is the home of what has no day.
//
// WHY A DATE: the product's stated reference is Things 3, organized by WHEN (Today / Upcoming / Someday). Without a
// date, the board could only answer "what exists", never "what is for today", and Today had to pour out ALL open
// tasks, cut at an arbitrary ceiling of 6. The date is neither a deadline nor nagging: it is the verb that was
// missing to TAKE next week's things out of today. No "N days late", no red: yesterday's task appears today, with
// its date said quietly. Information, never a scoreboard.

/** 'YYYY-MM-DD' (local day). Empty string = no date. */
export type IsoDay = string;

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDay(v: unknown): v is IsoDay {
  return typeof v === "string" && ISO_RE.test(v);
}

/** A task's date from the payload (any junk → no date). */
export function taskDate(payload: Record<string, unknown> | undefined): IsoDay {
  return payload && isIsoDay(payload.date) ? payload.date : "";
}

/** The task's due date (`payload.deadline`), separate from the "when to do". Junk → no due date. */
export function taskDeadline(payload: Record<string, unknown> | undefined): IsoDay {
  return payload && isIsoDay(payload.deadline) ? payload.deadline : "";
}

/** The task time ("HH:MM") on its day, or "". Only valid with a date: without a day there is no when to remind. */
export function taskTime(payload: Record<string, unknown> | undefined): string {
  return payload &&
    isIsoDay(payload.date) &&
    typeof payload.time === "string" &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(payload.time)
    ? payload.time
    : "";
}

/** Adds days to a local ISO date, in UTC (immune to daylight saving). */
export function shiftIso(iso: IsoDay, days: number): IsoDay {
  if (!isIsoDay(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const t = Date.UTC(y!, (m ?? 1) - 1, d ?? 1) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** How the date reads relative to today. "past" is NOT overdue: it is just a date that has passed. */
export type WhenKind = "none" | "past" | "today" | "tomorrow" | "soon";

export function whenKind(iso: IsoDay, todayIso: IsoDay): WhenKind {
  if (!isIsoDay(iso) || !isIsoDay(todayIso)) return "none";
  if (iso < todayIso) return "past";
  if (iso === todayIso) return "today";
  if (iso === shiftIso(todayIso, 1)) return "tomorrow";
  return "soon";
}

/**
 * Temporal group of the "by date" lens.
 * - `due` → has a date of today or earlier (belongs to today, wherever it comes from)
 * - `next` → has a date ahead
 * - `someday` → no date (the board's normal case)
 */
export type WhenGroup = "due" | "next" | "someday" | "later";
export const WHEN_GROUPS: readonly WhenGroup[] = ["due", "next", "someday", "later"];

export function whenGroup(iso: IsoDay, todayIso: IsoDay): WhenGroup {
  if (!isIsoDay(iso)) return "someday";
  return iso <= todayIso ? "due" : "next";
}

/** Has the task already "arrived"? (today or earlier, or has no date): who enters the Today mirror. */
export function isDueBy(iso: IsoDay, todayIso: IsoDay): boolean {
  return !isIsoDay(iso) || iso <= todayIso;
}

// ---------------------------------------------------------------------------
// Ordem
// ---------------------------------------------------------------------------

/** The minimum the sorting needs to know about a row. */
export interface Positioned {
  position: number;
  date: IsoDay;
  /** "For later" (payload.later): off Today, in the last group of the date lens. */
  later?: boolean;
}

/**
 * Order within a temporal group: dated ones come first (ascending date); undated keep the MANUAL ORDER (position).
 * Stable: no tie reorganizes the list by itself (CONTRACTS §5).
 */
export function compareWhen(a: Positioned, b: Positioned): number {
  const da = isIsoDay(a.date) ? a.date : "";
  const db = isIsoDay(b.date) ? b.date : "";
  if (da && db && da !== db) return da < db ? -1 : 1;
  if (da && !db) return -1;
  if (!da && db) return 1;
  return a.position - b.position;
}

/** Groups by `due` · `next` · `someday`, already sorted, returning only groups with content. */
export function groupByWhen<T extends Positioned>(list: T[], todayIso: IsoDay): { key: WhenGroup; items: T[] }[] {
  const buckets = new Map<WhenGroup, T[]>();
  for (const it of list) {
    const g = it.later ? "later" : whenGroup(it.date, todayIso);
    const arr = buckets.get(g);
    if (arr) arr.push(it);
    else buckets.set(g, [it]);
  }
  return WHEN_GROUPS.filter((g) => (buckets.get(g)?.length ?? 0) > 0).map((g) => ({
    key: g,
    items: [...buckets.get(g)!].sort(compareWhen),
  }));
}

// Manual reordering

export interface PositionUpdate {
  id: string;
  position: number;
}

/**
 * Moves a row one slot up/down WITHIN the visible list.
 *
 * Returns only the positions that changed (narrow mutation, CONTRACTS §10: two PATCHes of one column, never a "save
 * the whole list"). Existing positions become "slots": the reordered list occupies the same slots, so the rest of
 * the board (archived, other sections) does not move. Repeated slots (old data with equal position) are untied
 * here: two equal positions order nothing, and without this "move" would be inert.
 */
export function movePositions(
  list: readonly { id: string; position: number }[],
  index: number,
  dir: -1 | 1,
): PositionUpdate[] {
  const j = index + dir;
  if (index < 0 || index >= list.length || j < 0 || j >= list.length) return [];

  const slots = list.map((i) => i.position).sort((a, b) => a - b);
  for (let i = 1; i < slots.length; i++) {
    if (slots[i]! <= slots[i - 1]!) slots[i] = slots[i - 1]! + 1;
  }

  const next = [...list];
  const tmp = next[index]!;
  next[index] = next[j]!;
  next[j] = tmp;

  return next.map((it, i) => ({ id: it.id, position: slots[i]! })).filter((u, i) => u.position !== next[i]!.position);
}

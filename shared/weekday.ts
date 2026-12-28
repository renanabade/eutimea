// shared/weekday.ts: THE WEEKDAY AT THE BOUNDARY WITH THE MODEL.
//
// Internally eutimea uses 0=Sunday … 6=Saturday (Rhythm payload.dow, Timetable and Studies slot.weekday, and JS
// `getDay()`, which the whole UI consumes). That is a database contract and does not change.
//
// What changes is the EDGE: an ambiguous numeric contract made the model shift the whole timetable by one day
// (Monday became Sunday, Tuesday became Monday), because "1 = Monday" is as common a convention as "0 = Monday",
// and an LLM has no way to know which one is on the other side. Names have no such ambiguity: `monday` is Monday in
// any convention.
//
// The rule, in one line: the model writes a NAME, the Worker converts it to a number. No new capability may ask the
// model for a raw index again.

export const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type WeekdayName = (typeof WEEKDAY_NAMES)[number];

const INDEX_BY_NAME = new Map<string, number>(WEEKDAY_NAMES.map((name, index) => [name, index]));

export function isWeekdayName(value: unknown): value is WeekdayName {
  return typeof value === "string" && INDEX_BY_NAME.has(value);
}

/**
 * Name → internal index. An already internal number passes straight through: the conversion is deliberately
 * idempotent, so the same schema accepts the new contract and the numeric test history.
 */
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

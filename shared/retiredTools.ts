// shared/retiredTools.ts: tools removed from the interface in the 2026-11 redesign.
//
// The product kept Today, Rhythm, Tasks, Calendar, progression, Areas, Lists, Shopping and NOW. Lists stay because
// the day's loose items live in a `list` source. The Timetable (`timetable`) came back on 2026-11-11 as a Calendar
// layer: it repeats every week without depending on events. The Note (`note`) came back the same day as a Today
// card: a pinned reminder, not the Notebook. Studies (`planner`) came back on 2026-12-27, to organize college on
// Today. The Notebook (`note_pages`, not a source) came back on 2026-12-28 on its own screen. The types below remain in the database, sync and migrations (additive schema, old offline clients), but no
// screen, widget or notification shows them. This list is the single source of that rule.

import type { SourceType } from "./types";

export const RETIRED_SOURCE_TYPES: ReadonlySet<SourceType> = new Set<SourceType>(["cycle", "reading_list", "workout"]);

export function isRetiredSource(source: { type: SourceType | string }): boolean {
  return RETIRED_SOURCE_TYPES.has(source.type as SourceType);
}

/**
 * Last day to download what was stored in the Assistant, Finance and Reading. Workout and Home will come
 * back (decision of 2026-12-27): their data has no deadline and is not deleted. The redesign notice shows this
 * date; deleting data after it is a separate step that only the owner decides to run.
 */
export const RETIRED_DATA_EXPORT_UNTIL = "2027-02-28";

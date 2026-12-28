import { getItemsForDate } from "@shared/engines";
import type { Source, SourceItem } from "@shared/types";

/** The next pending occurrence follows the same engine and keys as Today and the weekly grid. */
export function nextRhythmPractice(source: Source, items: SourceItem[], today: Date, doneKeys?: ReadonlySet<string>) {
  if (source.type !== "rhythm" || source.hidden) return null;
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(today);
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() + offset);
    const lines = getItemsForDate(source, items, date).filter((line) => !doneKeys?.has(line.source_key));
    if (lines.length) return { date, lines };
  }
  return null;
}

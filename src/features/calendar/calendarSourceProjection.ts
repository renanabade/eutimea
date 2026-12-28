import type { AgendaOccurrence } from "@shared/types";
import type { SourceWithItems } from "@/lib/sources";
import { getItemsForDate } from "@shared/engines";
import { timetableForDate } from "@shared/plannerConfig";
import { workoutForDate } from "@shared/workout";
import { isoDate } from "@shared/occurrence";
import { sourceKey } from "@shared/keys";
import { taskCompletionKey, taskRecurrence, taskRecursOn } from "@shared/taskRecurrence";

export interface SourceOccurrence extends AgendaOccurrence {
  source_view: true;
}
export const isSourceOccurrence = (row: AgendaOccurrence): row is SourceOccurrence =>
  "source_view" in row && row.source_view === true;

export interface SourceChip {
  key: string;
  sourceKey: string;
  title: string;
  time?: string;
  end?: string;
  detail?: string;
}
const noKeys = new Set<string>();

// The individual tabs and the combined view use the same domain projection.
export function calendarSourceChips(source: SourceWithItems, date: Date, grade = false): SourceChip[] {
  if (grade)
    return timetableForDate(source.config, date).map((slot) => ({
      key: slot.id,
      sourceKey: sourceKey(source.id, isoDate(date), `timetable:${slot.id}`),
      title: slot.label,
      time: slot.start,
      end: slot.end,
      detail: slot.detail,
    }));
  if (source.type === "tasks") {
    // On the Calendar a task appears on its due day (or on the repetition days), never on the others: it is Today
    // that gathers the undated and overdue ones.
    const day = isoDate(date);
    return source.items
      .filter((it) => !it.hidden && (it.payload.state ?? "active") === "active")
      .filter((it) => (taskRecurrence(it.payload) ? taskRecursOn(it.payload, day) : it.payload.date === day))
      .map((it) => ({ key: it.id, sourceKey: taskCompletionKey(source.id, it.id, it.payload, day), title: it.title }));
  }
  if (source.type === "workout")
    return workoutForDate(source, source.items, noKeys, date).map((line) => ({
      key: line.item.id,
      sourceKey: line.source_key,
      title: line.item.title.trim() || line.letter,
    }));
  return getItemsForDate(source, source.items, date).map((line) => ({
    key: line.item_id,
    sourceKey: line.source_key,
    title: line.title,
  }));
}

// These are display rows, never agenda_events. Source clicks return to their own editor.
export function projectCalendarSources(
  layers: { source: SourceWithItems; grade: boolean }[],
  days: Date[],
): SourceOccurrence[] {
  const rows: SourceOccurrence[] = [],
    seen = new Set<string>();
  for (const { source, grade } of layers) {
    if (source.hidden) continue;
    for (const day of days)
      for (const chip of calendarSourceChips(source, day, grade)) {
        if (seen.has(chip.sourceKey)) continue;
        seen.add(chip.sourceKey);
        rows.push({
          source_view: true,
          event_id: `source:${chip.sourceKey}`,
          series_id: chip.key,
          source_id: source.id,
          date: isoDate(day),
          source_key: chip.sourceKey,
          title: chip.title,
          start_time: chip.time ?? null,
          end_time: chip.end || null,
          all_day: !chip.time,
          location: chip.detail || null,
          time_zone: null,
          task_source_id: null,
          tone: null,
          modified: false,
          recurrence: null,
          remind_days: null,
        });
      }
  }
  return rows;
}

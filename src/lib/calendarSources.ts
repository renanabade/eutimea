import type { SourceWithItems } from "./sources";

/** Calendar collection: ownership changes permissions, not presence in the grid. */
export function calendarSourcesForAgenda(sources: SourceWithItems[]): SourceWithItems[] {
  return sources.filter((source) => source.type === "calendar").sort((a, b) => a.position - b.position);
}

/** Today's single seat aggregates own and shared calendars that promised to appear. */
export function calendarSourcesForToday(
  sources: SourceWithItems[],
  include: (source: SourceWithItems) => boolean = () => true,
): SourceWithItems[] {
  return sources
    .filter((source) => source.type === "calendar" && !source.hidden && !source.hide_today && include(source))
    .sort((a, b) => a.position - b.position);
}

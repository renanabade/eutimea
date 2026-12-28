/** Empty selection means an empty view; the agenda query uses [] to fetch all sources. */
export function filterCalendarSelection<T extends { source_id: string }>(occurrences: T[], sourceIds: string[]): T[] {
  const selected = new Set(sourceIds);
  return occurrences.filter((occurrence) => selected.has(occurrence.source_id));
}

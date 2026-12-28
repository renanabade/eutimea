import type { AgendaOccurrence } from "@shared/types";

export const clockMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
export const minuteClock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export function previousDate(date: string) {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}
export interface TimedPlacement {
  occ: AgendaOccurrence;
  start: number;
  end: number;
  column: number;
  columns: number;
}

export function occurrencesInRange(occurrences: AgendaOccurrence[], from: string, to: string) {
  return occurrences.filter((occ) => (occ.viewer_date ?? occ.date) >= from && (occ.viewer_date ?? occ.date) <= to);
}

/** Only geometry changes. The original date, ID and source_key still drive every mutation. */
export function layoutDay(occurrences: AgendaOccurrence[], date: string): TimedPlacement[] {
  const rows: TimedPlacement[] = [];
  for (const occ of occurrences) {
    const clock = occ.viewer_start_time ?? occ.start_time;
    if (occ.all_day || !clock) continue;
    const start = clockMinutes(clock);
    const endClock = occ.viewer_end_time ?? occ.end_time;
    const end = endClock ? clockMinutes(endClock) : Math.min(start + 60, 1440);
    const origin = occ.viewer_date ?? occ.date;
    const overnight = end < start;
    if (origin === date)
      rows.push({ occ, start, end: overnight ? 1440 : Math.max(start + 15, end), column: 0, columns: 1 });
    else if (overnight && origin === previousDate(date) && end > 0)
      rows.push({ occ, start: 0, end, column: 0, columns: 1 });
  }
  rows.sort((a, b) => a.start - b.start || b.end - a.end || a.occ.event_id.localeCompare(b.occ.event_id));
  let group: TimedPlacement[] = [],
    ends: number[] = [],
    groupEnd = -1;
  const finish = () => {
    for (const row of group) row.columns = ends.length;
  };
  for (const row of rows) {
    if (row.start >= groupEnd) {
      finish();
      group = [];
      ends = [];
      groupEnd = -1;
    }
    let column = ends.findIndex((end) => end <= row.start);
    if (column < 0) column = ends.length;
    row.column = column;
    ends[column] = row.end;
    group.push(row);
    groupEnd = Math.max(groupEnd, row.end);
  }
  finish();
  return rows;
}

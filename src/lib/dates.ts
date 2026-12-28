// src/lib/dates.ts: LOCAL date utilities (no time/zone), shared by the views that build day/week grids (cycle,
// planner). ISO dates here are local 'YYYY-MM-DD'.

const pad = (n: number) => String(n).padStart(2, "0");

export const atMidnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
/** Monday of the week of `d` (the week starts on Monday). */
export const mondayOf = (d: Date) => addDays(atMidnight(d), -((d.getDay() + 6) % 7));
export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const fmtDM = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const dateFromIso = (iso: string) => {
  const [y, m, dd] = iso.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, dd ?? 1);
};

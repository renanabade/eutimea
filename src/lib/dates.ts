// src/lib/dates.ts — utilidades de data LOCAIS (sem horário/fuso), compartilhadas pelas views
// que montam grades por dia/semana (ciclo, planner). Datas ISO aqui são 'YYYY-MM-DD' locais.

const pad = (n: number) => String(n).padStart(2, "0");

export const atMidnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
/** Segunda-feira da semana de `d` (semana começa na segunda). */
export const mondayOf = (d: Date) => addDays(atMidnight(d), -((d.getDay() + 6) % 7));
export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const fmtDM = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const dateFromIso = (iso: string) => {
  const [y, m, dd] = iso.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, dd ?? 1);
};

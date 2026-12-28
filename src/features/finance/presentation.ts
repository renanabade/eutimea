export const CENTAVOS = 100;

export const COR_CATEGORIA: Record<string, string> = {
  food: "1",
  home: "4",
  transport: "6",
  subscriptions: "5",
  leisure: "2",
  health: "3",
  education: "6",
  work: "2",
  salary: "3",
  gift: "5",
  other: "2",
  uncategorized: "2",
  card_unsorted: "5",
};

export function formatarDia(iso: string, locale: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(y!, (m ?? 1) - 1, d ?? 1));
}

export function rotuloMes(mes: string, locale: string): string {
  const [y, m] = mes.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(new Date(y!, (m ?? 1) - 1, 1));
}

export function rotuloDia(iso: string, hoje: string, locale: string, t: (k: string) => string): string {
  if (iso === hoje) return t("finance.tx.today");
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", weekday: "short" }).format(
    new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))),
  );
}

/** "nov." / "mar. de 2027": the year only appears when it is not that of the open month or the current one. */
export function rotuloMesCurto(mes: string, locale: string, referencia = new Date().toISOString().slice(0, 4)): string {
  const [y, m] = mes.split("-").map(Number);
  const opcoes: Intl.DateTimeFormatOptions =
    String(y) === referencia ? { month: "short" } : { month: "short", year: "numeric" };
  return new Intl.DateTimeFormat(locale, opcoes).format(new Date(y!, (m ?? 1) - 1, 1));
}

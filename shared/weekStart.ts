// shared/weekStart.ts — início da semana da conta, num lugar só. Calendário, Estudos, Grade,
// Ritmo, Estatísticas, seletores de repetição e o Worker leem daqui (`accountWeekStart`).
// Preferência de Ajustes (`users.week_start`) ou, no automático, a convenção do idioma e da
// região DA CONTA. As chaves `week-<segunda>-dow-N` do Ritmo (shared/occurrence.ts `mondayOf`)
// são contrato de dados e não mudam: só a ordem em que os dias aparecem segue este valor.
//
// Convenção de retorno: 0=domingo … 6=sábado (igual a Date.getDay()), pura e sem DOM.

/** Forma devolvida por `Intl.Locale#weekInfo` (mais novo) e `#getWeekInfo()` (mais antigo).
 *  `firstDay` usa numeração ISO 8601: 1=segunda … 7=domingo. */
interface WeekInfoLike {
  firstDay: number;
}

interface LocaleWithWeekInfo {
  weekInfo?: WeekInfoLike;
  getWeekInfo?: () => WeekInfoLike;
}

/** ISO 8601 (1=segunda…7=domingo) → convenção `Date.getDay()` (0=domingo…6=sábado). */
export function isoFirstDayToJs(isoFirstDay: number): number {
  return isoFirstDay % 7;
}

/**
 * Só entra em jogo quando o runtime não tem NENHUMA API de weekInfo (Safari/Firefox mais
 * antigos). Cobre só os 3 idiomas que o app fala (`src/i18n/index.ts`): inglês por convenção
 * norte-americana começa no domingo; português e espanhol, no norte do produto, na segunda.
 */
export function fallbackFirstDay(locale: string, region?: string | null): number {
  const tag = region ? `${locale}-${region}` : locale;
  const normalized = (tag || "").toLowerCase();
  // No fallback compatível não há tabela completa de CLDR. Cobrir en-GB evita a única
  // divergência cultural relevante dos locales suportados; o resto mantém a convenção segura.
  if (normalized === "en-gb") return 1;
  const base = normalized.split("-")[0];
  return base === "en" ? 0 : 1; // en → domingo; pt/es/demais → segunda
}

/** Primeiro dia da grade visual do mês, derivado do locale (0=domingo…6=sábado). */
export function firstDayOfWeek(locale: string, region?: string | null): number {
  try {
    const tag = region ? new Intl.Locale(locale, { region }).toString() : locale;
    const l = new Intl.Locale(tag) as Intl.Locale & LocaleWithWeekInfo;
    const info = l.weekInfo ?? l.getWeekInfo?.();
    if (info && typeof info.firstDay === "number") {
      return isoFirstDayToJs(info.firstDay);
    }
  } catch {
    /* locale inválido, ou API ausente — cai no fallback abaixo */
  }
  return fallbackFirstDay(locale, region);
}

/**
 * Preferência explícita da conta vence a convenção regional. `null`/ausente mantém o modo
 * automático; valores fora do contrato são ignorados defensivamente para a grade nunca quebrar.
 */
export function resolvedFirstDayOfWeek(
  preference: number | null | undefined,
  locale: string,
  region?: string | null,
): number {
  return typeof preference === "number" && Number.isInteger(preference) && preference >= 0 && preference <= 6
    ? preference
    : firstDayOfWeek(locale, region);
}

/** Os 7 dias (0=domingo…6=sábado) na ordem em que a grade os desenha, a partir de `weekStart`. */
export function weekdayOrderFrom(weekStart: number): number[] {
  return Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);
}

/** O "Automático" resolvido num lugar só: preferência da conta, senão idioma + região da conta.
 *  `fallbackLocale` cobre a conta ainda sem idioma gravado (o idioma aberto na interface). */
export function accountWeekStart(
  account: { week_start?: number | null; locale?: string | null; region?: string | null } | null | undefined,
  fallbackLocale = "en",
): number {
  return resolvedFirstDayOfWeek(account?.week_start, account?.locale || fallbackLocale, account?.region ?? null);
}

/** Primeiro dia (YYYY-MM-DD) da semana que contém `day`, começando em `weekStart`. */
export function weekStartDay(day: string, weekStart: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() - weekStart + 7) % 7));
  return date.toISOString().slice(0, 10);
}

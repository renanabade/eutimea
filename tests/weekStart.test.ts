import { describe, it, expect, afterEach, vi } from "vitest";
import {
  isoFirstDayToJs,
  fallbackFirstDay,
  firstDayOfWeek,
  resolvedFirstDayOfWeek,
  weekdayOrderFrom,
  accountWeekStart,
  weekStartDay,
} from "@shared/weekStart";

describe("início da semana da conta, num lugar só", () => {
  it("Ajustes vence o idioma; domingo e segunda mudam a semana inteira", () => {
    expect(accountWeekStart({ week_start: 0, locale: "de", region: "DE" })).toBe(0);
    expect(accountWeekStart({ week_start: 1, locale: "en", region: "US" })).toBe(1);
    expect(accountWeekStart({ week_start: null, locale: "en", region: "GB" })).toBe(firstDayOfWeek("en", "GB"));
    expect(weekStartDay("2026-10-28", 0)).toBe("2026-10-25"); // quarta → domingo anterior
    expect(weekStartDay("2026-10-28", 1)).toBe("2026-10-26"); // quarta → segunda anterior
    expect(weekStartDay("2026-10-25", 0)).toBe("2026-10-25");
    expect(weekStartDay("2026-10-25", 1)).toBe("2026-10-19");
  });
});

describe("weekStart (AG8 — grade do mês por locale)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("isoFirstDayToJs converte ISO 8601 (1=seg…7=dom) para Date.getDay() (0=dom…6=sáb)", () => {
    expect(isoFirstDayToJs(1)).toBe(1); // segunda
    expect(isoFirstDayToJs(6)).toBe(6); // sábado
    expect(isoFirstDayToJs(7)).toBe(0); // domingo
  });

  it("fallbackFirstDay: respeita a região do dispositivo quando weekInfo não existe", () => {
    expect(fallbackFirstDay("en")).toBe(0);
    expect(fallbackFirstDay("en-US")).toBe(0);
    expect(fallbackFirstDay("en", "GB")).toBe(1);
    expect(fallbackFirstDay("en-GB")).toBe(1);
    expect(fallbackFirstDay("pt")).toBe(1);
    expect(fallbackFirstDay("pt-BR")).toBe(1);
    expect(fallbackFirstDay("es")).toBe(1);
    expect(fallbackFirstDay("")).toBe(1);
  });

  it("weekdayOrderFrom desenha os 7 dias a partir do primeiro dia da semana", () => {
    expect(weekdayOrderFrom(1)).toEqual([1, 2, 3, 4, 5, 6, 0]); // seg..dom
    expect(weekdayOrderFrom(0)).toEqual([0, 1, 2, 3, 4, 5, 6]); // dom..sáb
  });

  it("resolvedFirstDayOfWeek deixa a preferência explícita vencer o locale", () => {
    expect(resolvedFirstDayOfWeek(1, "en-US", "US")).toBe(1);
    expect(resolvedFirstDayOfWeek(0, "pt", "PT")).toBe(0);
  });

  it("resolvedFirstDayOfWeek mantém null e valores inválidos no modo automático", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => ({ weekInfo: { firstDay: 7 } }) as unknown as Intl.Locale);
    expect(resolvedFirstDayOfWeek(null, "en-US", "US")).toBe(0);
    expect(resolvedFirstDayOfWeek(8, "en-US", "US")).toBe(0);
  });

  it("firstDayOfWeek prefere Intl.Locale#weekInfo quando disponível", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => ({ weekInfo: { firstDay: 7 } }) as unknown as Intl.Locale);
    expect(firstDayOfWeek("en-US")).toBe(0); // domingo, via weekInfo (não via tabela)
  });

  it("firstDayOfWeek cai para #getWeekInfo() quando não há o getter `weekInfo`", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(
      () => ({ getWeekInfo: () => ({ firstDay: 1 }) }) as unknown as Intl.Locale,
    );
    expect(firstDayOfWeek("pt")).toBe(1); // segunda, via getWeekInfo
  });

  it("firstDayOfWeek cai para a tabela quando NENHUMA API existe (browser antigo)", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => ({}) as unknown as Intl.Locale);
    expect(firstDayOfWeek("en")).toBe(0);
    expect(firstDayOfWeek("pt")).toBe(1);
  });

  it("firstDayOfWeek cai para a tabela quando o locale é inválido (Intl.Locale lança)", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => {
      throw new RangeError("locale inválido");
    });
    expect(firstDayOfWeek("pt")).toBe(1);
    expect(firstDayOfWeek("en")).toBe(0);
  });
});

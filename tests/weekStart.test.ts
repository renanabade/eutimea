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

describe("account week start, in one single place", () => {
  it("Settings beats the language; Sunday and Monday change the whole week", () => {
    expect(accountWeekStart({ week_start: 0, locale: "de", region: "DE" })).toBe(0);
    expect(accountWeekStart({ week_start: 1, locale: "en", region: "US" })).toBe(1);
    expect(accountWeekStart({ week_start: null, locale: "en", region: "GB" })).toBe(firstDayOfWeek("en", "GB"));
    expect(weekStartDay("2026-10-28", 0)).toBe("2026-10-25"); // Wednesday → previous Sunday
    expect(weekStartDay("2026-10-28", 1)).toBe("2026-10-26"); // Wednesday → previous Monday
    expect(weekStartDay("2026-10-25", 0)).toBe("2026-10-25");
    expect(weekStartDay("2026-10-25", 1)).toBe("2026-10-19");
  });
});

describe("weekStart (AG8, month grid by locale)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("isoFirstDayToJs converts ISO 8601 (1=Mon…7=Sun) to Date.getDay() (0=Sun…6=Sat)", () => {
    expect(isoFirstDayToJs(1)).toBe(1); // segunda
    expect(isoFirstDayToJs(6)).toBe(6); // Saturday
    expect(isoFirstDayToJs(7)).toBe(0); // domingo
  });

  it("fallbackFirstDay: respects the device region when weekInfo does not exist", () => {
    expect(fallbackFirstDay("en")).toBe(0);
    expect(fallbackFirstDay("en-US")).toBe(0);
    expect(fallbackFirstDay("en", "GB")).toBe(1);
    expect(fallbackFirstDay("en-GB")).toBe(1);
    expect(fallbackFirstDay("pt")).toBe(1);
    expect(fallbackFirstDay("pt-BR")).toBe(1);
    expect(fallbackFirstDay("es")).toBe(1);
    expect(fallbackFirstDay("")).toBe(1);
  });

  it("weekdayOrderFrom lays out the 7 days starting from the first day of the week", () => {
    expect(weekdayOrderFrom(1)).toEqual([1, 2, 3, 4, 5, 6, 0]); // seg..dom
    expect(weekdayOrderFrom(0)).toEqual([0, 1, 2, 3, 4, 5, 6]); // Sun..Sat
  });

  it("resolvedFirstDayOfWeek lets the explicit preference beat the locale", () => {
    expect(resolvedFirstDayOfWeek(1, "en-US", "US")).toBe(1);
    expect(resolvedFirstDayOfWeek(0, "pt", "PT")).toBe(0);
  });

  it("resolvedFirstDayOfWeek keeps null and invalid values in automatic mode", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => ({ weekInfo: { firstDay: 7 } }) as unknown as Intl.Locale);
    expect(resolvedFirstDayOfWeek(null, "en-US", "US")).toBe(0);
    expect(resolvedFirstDayOfWeek(8, "en-US", "US")).toBe(0);
  });

  it("firstDayOfWeek prefers Intl.Locale#weekInfo when available", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => ({ weekInfo: { firstDay: 7 } }) as unknown as Intl.Locale);
    expect(firstDayOfWeek("en-US")).toBe(0); // Sunday, via weekInfo (not via the table)
  });

  it("firstDayOfWeek falls back to #getWeekInfo() when there is no `weekInfo` getter", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(
      () => ({ getWeekInfo: () => ({ firstDay: 1 }) }) as unknown as Intl.Locale,
    );
    expect(firstDayOfWeek("pt")).toBe(1); // Monday, via getWeekInfo
  });

  it("firstDayOfWeek falls back to the table when NEITHER API exists (old browser)", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => ({}) as unknown as Intl.Locale);
    expect(firstDayOfWeek("en")).toBe(0);
    expect(firstDayOfWeek("pt")).toBe(1);
  });

  it("firstDayOfWeek falls back to the table when the locale is invalid (Intl.Locale throws)", () => {
    vi.spyOn(Intl, "Locale").mockImplementation(() => {
      throw new RangeError("locale inválido");
    });
    expect(firstDayOfWeek("pt")).toBe(1);
    expect(firstDayOfWeek("en")).toBe(0);
  });
});

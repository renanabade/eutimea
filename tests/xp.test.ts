// tests/xp.test.ts — a regra do XP e do nível da conta (shared/xp.ts, ARCHITECTURE §13).
import { describe, expect, it } from "vitest";
import { levelForXp, levelProgress, markXp, totalXp, xpForLevel, type XpMark } from "../shared/xp";

const mark = (over: Partial<XpMark>): XpMark => ({
  localDate: "2026-11-03",
  planned: true,
  type: "tasks",
  sourceKey: "s|o|i",
  ...over,
});

describe("XP", () => {
  it("o planejado vale mais: Ritmo 10, sessão de treino 15, série 2, o resto 5", () => {
    expect(markXp(mark({ type: "rhythm" }))).toBe(10);
    expect(markXp(mark({ type: "workout", sourceKey: "w|2026-11-03|A" }))).toBe(15);
    expect(markXp(mark({ type: "workout", sourceKey: "w|2026-11-03|A:ex1:s2" }))).toBe(2);
    expect(markXp(mark({ type: "tasks" }))).toBe(5);
    expect(markXp(mark({ type: null }))).toBe(5); // fonte apagada: o crédito continua
  });

  it("criar e marcar no mesmo dia vale 1, até 5 por dia; dia com o Ritmo completo soma 20", () => {
    const unplanned = Array.from({ length: 8 }, (_, i) => mark({ planned: false, sourceKey: `s|o|${i}` }));
    expect(totalXp(unplanned, 0)).toBe(5);
    expect(totalXp([...unplanned, mark({ planned: false, localDate: "2026-11-04" })], 0)).toBe(6);
    expect(totalXp([mark({ type: "rhythm" })], 2)).toBe(10 + 40);
  });

  it("dia de leitura soma 5; dia com lançamento no Financeiro ou escrita no Caderno soma 3", () => {
    expect(totalXp([], 0, { readingDays: 2, financeDays: 3 })).toBe(10 + 9);
    expect(totalXp([], 0, { writingDays: 2 })).toBe(6);
  });
});

describe("nível", () => {
  it("a curva: 0, 100, 300, 600, 1000", () => {
    expect([1, 2, 3, 4, 5].map(xpForLevel)).toEqual([0, 100, 300, 600, 1000]);
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(99)).toBe(1);
    expect(levelForXp(100)).toBe(2);
    expect(levelForXp(1000)).toBe(5);
  });

  it("o progresso respeita o nível já alcançado, que nunca cai", () => {
    expect(levelProgress(350)).toEqual({ level: 3, xp: 350, into: 50, span: 300 });
    expect(levelProgress(250, 3)).toMatchObject({ level: 3, into: 0 });
  });
});

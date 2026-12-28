// Padrões da rotina (shared/routineInsights.ts): as três fórmulas, as amostras mínimas, os
// desempates, os casos sem amostra e o corte do plano grátis. Tudo determinístico.
import { describe, expect, it } from "vitest";
import { addDays } from "../shared/statistics";
import {
  bestPeriod,
  earlyStartImpact,
  hardestWeekday,
  insightInputFromRows,
  monthDelta,
  routineInsights,
  type InsightDay,
  type InsightInput,
  type InsightPeriod,
} from "../shared/routineInsights";

const TODAY = "2026-12-10"; // quinta-feira
const day = (offset: number, items: Array<[string, boolean]>, firstHour: number | null = null): InsightDay => ({
  date: addDays(TODAY, offset),
  items: items.map(([id, done]) => ({ id, done })),
  firstHour,
});
const input = (days: InsightDay[], over: Partial<InsightInput> = {}): InsightInput => ({
  today: TODAY,
  days,
  paused: new Set(),
  periods: new Map(),
  observedDays: 30,
  firstMarkDay: addDays(TODAY, -90),
  premium: true,
  ...over,
});
const periods = (entries: Record<string, InsightPeriod | null>) => new Map(Object.entries(entries));
/** `n` dias seguidos terminando ontem (offsets −n..−1), cada um gerado por `make(offset)`. */
const range = (n: number, make: (offset: number) => InsightDay) =>
  Array.from({ length: n }, (_, index) => make(index - n));

describe("#1 melhor período", () => {
  const p = periods({ m: "morning", a: "afternoon", e: "evening" });

  it("precisa de 3 dias com marca e 5 previstas com período", () => {
    const two = [
      day(-1, [
        ["m", true],
        ["a", true],
        ["e", true],
      ]),
      day(-2, [
        ["m", true],
        ["a", false],
        ["e", true],
      ]),
      day(-3, [
        ["m", false],
        ["a", false],
      ]),
    ];
    expect(bestPeriod(input(two, { periods: p }), 7)).toBeNull();
    const three = [
      ...two.slice(0, 2),
      day(-3, [
        ["m", true],
        ["a", false],
      ]),
    ];
    expect(bestPeriod(input(three, { periods: p }), 7)).toMatchObject({ kind: "compare", period: "morning", pct: 100 });
  });

  it("empate no percentual: vence quem fez mais; depois manhã > tarde > noite", () => {
    // manhã 2/4 = 50%, tarde 1/2 = 50%: vence manhã (mais feitas).
    const days = [
      day(-1, [
        ["m", true],
        ["a", true],
      ]),
      day(-2, [
        ["m", true],
        ["a", false],
      ]),
      day(-3, [
        ["m", false],
        ["e", true],
      ]),
      day(-4, [["m", false]]),
    ];
    expect(bestPeriod(input(days, { periods: p }), 7)).toMatchObject({ period: "morning", pct: 50, done: 2 });
    // tarde 2/2 e noite 2/2: empate total → tarde (vem antes da noite).
    const tie = [
      day(-1, [
        ["a", true],
        ["e", true],
      ]),
      day(-2, [
        ["a", true],
        ["e", true],
      ]),
      day(-3, [
        ["a", false],
        ["e", false],
      ]),
      day(-4, [
        ["a", true],
        ["e", true],
      ]),
    ];
    expect(bestPeriod(input(tie, { periods: p }), 7)).toMatchObject({ period: "afternoon", pct: 75 });
  });

  it("só um período: frase do período único", () => {
    const days = [
      day(-1, [["m", true]]),
      day(-2, [["m", true]]),
      day(-3, [["m", true]]),
      day(-4, [["m", false]]),
      day(-5, [["m", true]]),
    ];
    expect(bestPeriod(input(days, { periods: p }), 7)).toEqual({ kind: "single", period: "morning", pct: 80 });
  });

  it("sem período: a prática mais firme, com rótulo de período se o nome se repete (F-16)", () => {
    const none = periods({ x: null, y: null });
    const titles = new Map([
      ["x", "Ler"],
      ["y", "ler "],
    ]);
    const days = [
      day(-1, [
        ["x", true],
        ["y", false],
      ]),
      day(-2, [
        ["x", true],
        ["y", true],
      ]),
      day(-3, [
        ["x", true],
        ["y", false],
      ]),
    ];
    expect(bestPeriod(input(days, { periods: none, titles }), 7)).toEqual({
      kind: "habit",
      item_id: "x",
      title: "Ler",
      period: null,
      homonym: true,
      pct: 100,
    });
    expect(bestPeriod(input(days.slice(0, 2), { periods: none }), 7)).toBeNull();
  });

  it("hoje entra só com o que já foi feito", () => {
    const days = [
      day(0, [
        ["m", false],
        ["a", true],
      ]),
      day(-1, [
        ["m", true],
        ["a", false],
      ]),
      day(-2, [
        ["m", true],
        ["a", false],
      ]),
      day(-3, [["m", true]]),
    ];
    // Sem hoje pendente: manhã 3/3, tarde 1/3. A manhã pendente de hoje não puxa a taxa para baixo.
    expect(bestPeriod(input(days, { periods: p }), 7)).toMatchObject({ period: "morning", pct: 100 });
  });

  it("dia pausado sai do numerador e do denominador", () => {
    const days = [
      day(-1, [
        ["m", true],
        ["a", true],
      ]),
      day(-2, [
        ["m", true],
        ["a", true],
      ]),
      day(-3, [
        ["m", true],
        ["a", true],
      ]),
      day(-4, [
        ["m", false],
        ["a", false],
      ]),
    ];
    const paused = new Set([addDays(TODAY, -4)]);
    expect(bestPeriod(input(days, { periods: p, paused }), 7)).toMatchObject({ pct: 100 });
    expect(bestPeriod(input(days, { periods: p }), 7)).toMatchObject({ pct: 75 });
  });

  it("janela de 7 dias ignora o que veio antes", () => {
    const old = range(20, (o) =>
      day(o, [
        ["m", false],
        ["a", true],
      ]),
    );
    const recent = [
      day(-1, [
        ["m", true],
        ["a", false],
      ]),
      day(-2, [
        ["m", true],
        ["a", false],
      ]),
      day(-3, [
        ["m", true],
        ["a", false],
      ]),
    ];
    const days = [...old.filter((d) => d.date < addDays(TODAY, -6)), ...recent];
    expect(bestPeriod(input(days, { periods: p }), 7)).toMatchObject({ period: "morning", pct: 100 });
  });
});

describe("#2 dia mais difícil", () => {
  it("exige 3 dias da semana com pelo menos 2 ocorrências", () => {
    const days = range(7, (o) => day(o, [["x", o % 2 === 0]]));
    expect(hardestWeekday(input(days), 30)).toBeNull();
  });

  it("acha o dia com menor taxa e chama de semana equilibrada acima de 90%", () => {
    // 28 dias fechados: quartas (dow 3) falham, os outros dias acertam.
    const days = range(28, (o) => {
      const d = addDays(TODAY, o);
      const wed = new Date(`${d}T12:00:00Z`).getUTCDay() === 3;
      return day(o, [
        ["x", !wed],
        ["y", true],
      ]);
    });
    expect(hardestWeekday(input(days), 30)).toEqual({ kind: "hardest", weekday: 3, pct: 50 });
    const steady = range(28, (o) =>
      day(o, [
        ["x", true],
        ["y", true],
      ]),
    );
    expect(hardestWeekday(input(steady), 30)).toEqual({ kind: "steady", pct: 100 });
  });

  it("empate no percentual: vence quem tem mais falhas absolutas", () => {
    // Segundas e terças a 50%; nas segundas são 4 previstas por dia (mais falhas absolutas).
    const days = range(14, (o) => {
      const dow = new Date(`${addDays(TODAY, o)}T12:00:00Z`).getUTCDay();
      if (dow === 1)
        return day(o, [
          ["x", true],
          ["y", false],
          ["z", true],
          ["w", false],
        ]); // 50%, 2 falhas por dia
      if (dow === 2)
        return day(o, [
          ["x", true],
          ["y", false],
        ]); // 50%, 1 falha por dia
      return day(o, [["x", true]]);
    });
    expect(hardestWeekday(input(days), 30)).toEqual({ kind: "hardest", weekday: 1, pct: 50 });
  });

  it("hoje e dias pausados ficam de fora", () => {
    const days = [...range(28, (o) => day(o, [["x", true]])), day(0, [["x", false]])];
    expect(hardestWeekday(input(days), 30)).toEqual({ kind: "steady", pct: 100 });
    const withMiss = range(28, (o) => day(o, [["x", o !== -7 && o !== -14]]));
    const paused = new Set([addDays(TODAY, -7), addDays(TODAY, -14)]);
    expect(hardestWeekday(input(withMiss, { paused }), 30)).toEqual({ kind: "steady", pct: 100 });
    expect(hardestWeekday(input(withMiss), 30)).toMatchObject({ kind: "hardest", pct: 50 });
  });
});

describe("#3 começar antes das 10h", () => {
  const mk = (early: Array<boolean>, late: Array<boolean>) => {
    const days: InsightDay[] = [];
    let offset = -1;
    for (const perfect of early)
      days.push(
        day(
          offset--,
          [
            ["x", true],
            ["y", perfect],
          ],
          8,
        ),
      );
    for (const perfect of late)
      days.push(
        day(
          offset--,
          [
            ["x", true],
            ["y", perfect],
          ],
          15,
        ),
      );
    return days;
  };

  it("exige 3 dias cedo e 3 depois", () => {
    expect(earlyStartImpact(input(mk([true, true], [false, false, false])), 30)).toBeNull();
  });

  it("multiplicador com teto 3×+ e percentual quando P_late = 0", () => {
    expect(earlyStartImpact(input(mk([true, true, true, true], [true, false, false, false])), 30)).toEqual({
      kind: "ratio",
      mult: "3+",
      early_pct: 100,
      late_pct: 25,
    });
    expect(earlyStartImpact(input(mk([true, true, true, false], [true, true, false, false])), 30)).toEqual({
      kind: "ratio",
      mult: "1.5",
      early_pct: 75,
      late_pct: 50,
    });
    expect(earlyStartImpact(input(mk([true, false, false], [false, false, false])), 30)).toEqual({
      kind: "percent",
      early_pct: 33,
      late_pct: 0,
    });
    const result = earlyStartImpact(input(mk([true, true, true], [false, false, false])), 30);
    expect(result).toEqual({ kind: "percent", early_pct: 100, late_pct: 0 });
    expect(JSON.stringify(result)).not.toMatch(/NaN|Infinity/);
  });

  it("sem vantagem antes das 10h: mostra o padrão real", () => {
    expect(earlyStartImpact(input(mk([true, false, false], [true, true, false])), 30)).toEqual({
      kind: "late",
      early_pct: 33,
      late_pct: 67,
    });
  });

  it("razão abaixo de 1,5 com vantagem de 10 p.p.: só percentual", () => {
    // 80% vs 60%: +20 p.p., razão 1,33.
    expect(earlyStartImpact(input(mk([true, true, true, true, false], [true, true, true, false, false])), 30)).toEqual({
      kind: "percent",
      early_pct: 80,
      late_pct: 60,
    });
  });

  it("hoje, dias pausados e dias sem horário ficam de fora", () => {
    const days = [day(0, [["x", true]], 7), ...mk([true, true], [false, false, false]), day(-20, [["x", true]], null)];
    expect(earlyStartImpact(input(days), 30)).toBeNull();
    const base = mk([true, true, true], [false, false, false]);
    expect(earlyStartImpact(input(base), 30)).not.toBeNull();
    const paused = new Set([base[0]!.date]);
    expect(earlyStartImpact(input(base, { paused }), 30)).toBeNull();
  });
});

describe("comparativo mês a mês (Premium)", () => {
  it("compara os 30 dias fechados com os 30 anteriores e exige 7 dias antes", () => {
    const days = [
      ...range(60, (o) =>
        day(o, [
          ["x", o >= -30],
          ["y", true],
        ]),
      ),
    ];
    expect(monthDelta(input(days))).toEqual({ curr_pct: 100, delta_pp: 50 });
    const short = range(35, (o) => day(o, [["x", true]]));
    expect(monthDelta(input(short))).toBeNull();
  });
});

describe("painel e o corte do plano grátis", () => {
  const p = periods({ m: "morning", a: "afternoon" });
  const days = range(30, (o) =>
    day(
      o,
      [
        ["m", true],
        ["a", o % 3 === 0],
      ],
      8,
    ),
  );

  it("grátis: só o #1 sai com valor; os outros vão só como metadados", () => {
    const free = routineInsights(input(days, { periods: p, premium: false, observedDays: 18 }));
    expect(free.window).toBe(7);
    expect(free.insights[0]).toMatchObject({ id: "best_period", locked: false, ready: true, window: 7 });
    expect(free.insights.slice(1)).toEqual([
      { id: "hardest_weekday", locked: true, ready: true, minDays: 14, observedDays: 18 },
      { id: "early_start_impact", locked: true, ready: true, minDays: 14, observedDays: 18 },
      { id: "month_delta", locked: true, ready: false, minDays: 28, observedDays: 18 },
    ]);
  });

  it("Premium: tudo aberto, cada um no seu mínimo de dias", () => {
    const premium = routineInsights(input(days, { periods: p, observedDays: 20 }));
    expect(premium.window).toBe(30);
    expect(premium.insights.map((i) => [i.id, i.locked, i.ready])).toEqual([
      ["best_period", false, true],
      ["hardest_weekday", false, true],
      ["early_start_impact", false, true],
      ["month_delta", false, false],
    ]);
    expect(premium.insights[3]).toMatchObject({ value: null });
  });

  it("menos de 3 dias: coleta, sem valor nenhum", () => {
    const fresh = routineInsights(input(days, { periods: p, premium: false, observedDays: 2 }));
    expect(fresh.insights[0]).toMatchObject({
      id: "best_period",
      ready: false,
      value: null,
      observedDays: 2,
      minDays: 3,
    });
  });
});

describe("linhas do banco no fuso da conta", () => {
  it("dia, hora da primeira marca e dias contados seguem o fuso da conta, não o UTC", () => {
    // Prática diária, de manhã, criada há 30 dias. Marcada às 23:30 de São Paulo (02:30 UTC do dia seguinte).
    const today = "2026-12-10";
    const monday = (date: string) => {
      const d = new Date(`${date}T12:00:00Z`);
      return addDays(date, -((d.getUTCDay() + 6) % 7));
    };
    const key = (date: string) => {
      const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
      return `src|week-${monday(date)}-dow-${dow}|item`;
    };
    const completions = [-3, -2, -1].map((offset) => {
      const date = addDays(today, offset);
      return {
        source_key: key(date),
        source_id: "src",
        source_type: "rhythm",
        scope_key: null,
        completed_at: `${addDays(date, 1)}T02:30:00.000Z`,
        active: 1,
      };
    });
    const built = insightInputFromRows({
      today,
      timeZone: "America/Sao_Paulo",
      coverageStartedAt: "2026-10-01T12:00:00Z",
      itemEvents: [
        {
          id: 1,
          source_id: "src",
          item_id: "item",
          dow_json: "[0,1,2,3,4,5,6]",
          active: 1,
          recorded_at: "2026-10-01T12:00:00Z",
        },
      ],
      sourceEvents: [{ id: 1, source_id: "src", active: 1, recorded_at: "2026-10-01T12:00:00Z" }],
      completions,
      pausedDays: [],
      periods: new Map([["item", "morning" as const]]),
      premium: false,
    });
    expect(built.observedDays).toBe(3);
    expect(built.firstMarkDay).toBe(addDays(today, -3));
    const yesterday = built.days.find((d) => d.date === addDays(today, -1))!;
    expect(yesterday).toEqual({ date: addDays(today, -1), items: [{ id: "item", done: true }], firstHour: 23 });
    // Em UTC a mesma marca cairia no dia seguinte e não provaria a ocorrência daquele dia.
    const utc = insightInputFromRows({
      ...{
        today,
        timeZone: "UTC",
        coverageStartedAt: "2026-10-01T12:00:00Z",
        itemEvents: [
          {
            id: 1,
            source_id: "src",
            item_id: "item",
            dow_json: "[0,1,2,3,4,5,6]",
            active: 1,
            recorded_at: "2026-10-01T12:00:00Z",
          },
        ],
        sourceEvents: [{ id: 1, source_id: "src", active: 1, recorded_at: "2026-10-01T12:00:00Z" }],
        completions,
        pausedDays: [],
        periods: new Map([["item", "morning" as const]]),
        premium: false,
      },
    });
    expect(utc.days.find((d) => d.date === addDays(today, -1))!.firstHour).toBeNull();
  });

  it("prática criada depois de um dia não entra no previsto desse dia", () => {
    const today = "2026-12-10";
    const built = insightInputFromRows({
      today,
      timeZone: "UTC",
      coverageStartedAt: "2026-10-01T12:00:00Z",
      itemEvents: [
        {
          id: 1,
          source_id: "src",
          item_id: "item",
          dow_json: "[0,1,2,3,4,5,6]",
          active: 1,
          recorded_at: `${addDays(today, -2)}T12:00:00Z`,
        },
      ],
      sourceEvents: [{ id: 1, source_id: "src", active: 1, recorded_at: "2026-10-01T12:00:00Z" }],
      completions: [],
      pausedDays: [],
      periods: new Map(),
      premium: false,
    });
    expect(built.days.find((d) => d.date === addDays(today, -3))!.items).toEqual([]);
    expect(built.days.find((d) => d.date === addDays(today, -2))!.items).toHaveLength(1);
  });
});

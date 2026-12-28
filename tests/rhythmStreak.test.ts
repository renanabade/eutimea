// tests/rhythmStreak.test.ts: THE RHYTHM STREAK, rule by rule.
//
// This product spent its whole life without a streak on purpose. The 2026-09-03 decision admits one, and the
// difference between "information" and "pressure" is not in the copy, it is in these rules. So each has its own
// case here, especially the three that keep the app from blaming someone:
//
//   • a day with nothing scheduled is NEUTRAL (passes through, does not break);
//   • TODAY still open does not break;
//   • a new item does NOT charge for days on which it did not exist.
//
// If any of these falls, the streak becomes what the product has refused for a year.

import { describe, expect, it } from "vitest";
import { computeRhythmStreak, rhythmDayProgress, type RhythmStreakSlot } from "@shared/rhythmStreak";
import { sourceKey } from "@shared/keys";
import { weekOccurrenceKey, fromIso, isoDate } from "@shared/occurrence";

const FONTE = "src-ritmo";

/** The key the engine would write if the person checked `itemId` on day `iso`. */
function marca(iso: string, itemId: string): string {
  const d = fromIso(iso);
  return sourceKey(FONTE, weekOccurrenceKey(d, d.getDay()), itemId);
}

/** Checks several items on several days at once. */
function marcas(pares: Array<[string, string[]]>): Set<string> {
  const s = new Set<string>();
  for (const [iso, ids] of pares) for (const id of ids) s.add(marca(iso, id));
  return s;
}

function dias(base: string, n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = fromIso(base);
    d.setDate(d.getDate() - i);
    out.push(isoDate(d));
  }
  return out;
}

const todoDia = (id: string, since?: string): RhythmStreakSlot => ({ itemId: id, dow: undefined, since });

const calcular = (slots: RhythmStreakSlot[], doneKeys: Set<string>, today: string, windowDays = 30) =>
  computeRhythmStreak({ sourceId: FONTE, slots, doneKeys, today, windowDays });

describe("Rhythm streak · what counts", () => {
  const HOJE = "2026-09-03"; // Thursday

  it("a complete day counts; the streak is the run of complete days up to today", () => {
    const slots = [todoDia("a"), todoDia("b")];
    const cinco = dias(HOJE, 5);
    const done = marcas(cinco.map((d) => [d, ["a", "b"]] as [string, string[]]));
    const r = calcular(slots, done, HOJE);
    expect(r.current).toBe(5);
    expect(r.best).toBe(5);
    expect(r.today).toEqual({ programmed: 2, done: 2 });
  });

  it("a PARTIAL day does not count and breaks the streak (the chosen rule was 'all items')", () => {
    const slots = [todoDia("a"), todoDia("b")];
    const [d1, d2, d3] = dias(HOJE, 3);
    const done = marcas([
      [d1!, ["a", "b"]],
      [d2!, ["a"]], // partial: only half
      [d3!, ["a", "b"]],
    ]);
    const r = calcular(slots, done, HOJE);
    expect(r.current).toBe(1); // only today; yesterday's partial cut it
    expect(r.best).toBe(1);
  });

  it("a day with NO scheduled item is neutral: passes through the streak without breaking", () => {
    // "a" only falls on Thursday (4) and Friday (5). Saturday and Sunday have nothing scheduled.
    const slots: RhythmStreakSlot[] = [{ itemId: "a", dow: [4, 5] }];
    // Fri 28/08, Thu 03/09, with days with nothing scheduled between them
    const done = marcas([
      ["2026-08-27", ["a"]],
      ["2026-08-28", ["a"]],
      ["2026-09-03", ["a"]],
    ]);
    const r = calcular(slots, done, "2026-09-03");
    // 27/08 (Thu), 28/08 (Fri) and 03/09 (Thu) count; the days in between are neutral and do not cut. 03/09 and
    // 04/09... what matters: the streak did not reset over the weekend.
    expect(r.current).toBeGreaterThanOrEqual(3);
  });

  it("a whole week with NOTHING scheduled neither counts nor breaks", () => {
    const slots: RhythmStreakSlot[] = [{ itemId: "a", dow: [1] }]; // Monday only
    const r = calcular(slots, new Set(), "2026-09-03", 5); // 5-day window, no Monday inside
    expect(r.current).toBe(0);
    expect(r.best).toBe(0);
    expect(r.today).toEqual({ programmed: 0, done: 0 });
  });
});

describe("Rhythm streak · what must NOT become pressure", () => {
  const HOJE = "2026-09-03";

  it("an open TODAY does not break: yesterday's streak still holds", () => {
    const slots = [todoDia("a")];
    const done = marcas(
      dias(HOJE, 4)
        .slice(0, 3)
        .map((d) => [d, ["a"]] as [string, string[]]),
    );
    const r = calcular(slots, done, HOJE);
    expect(r.current).toBe(3); // the 3 previous days; today has not closed yet
    expect(r.today).toEqual({ programmed: 1, done: 0 });
  });

  it("today closes and the streak gains +1, with nothing else changing", () => {
    const slots = [todoDia("a")];
    const quatro = dias(HOJE, 4);
    const r = calcular(slots, marcas(quatro.map((d) => [d, ["a"]] as [string, string[]])), HOJE);
    expect(r.current).toBe(4);
  });

  it("a NEW item does not charge for days on which it did not exist", () => {
    // "antigo" has existed for a long time and was done every day; "novo" was born TODAY.
    const dez = dias(HOJE, 10);
    const slots = [todoDia("antigo"), todoDia("novo", HOJE)];
    const done = marcas([...dez.map((d) => [d, ["antigo"]] as [string, string[]]), [HOJE, ["novo"]]]);
    const r = calcular(slots, done, HOJE);
    expect(r.current, "adicionar um hábito hoje não pode matar a sequência").toBe(10);
  });

  it("without `since`, the same new item would destroy the streak: this is what the rule prevents", () => {
    const dez = dias(HOJE, 10);
    const semSince = [todoDia("antigo"), todoDia("novo")]; // new, without a birth date
    const done = marcas([...dez.map((d) => [d, ["antigo"]] as [string, string[]]), [HOJE, ["novo"]]]);
    expect(calcular(semSince, done, HOJE).current).toBe(1); // only today survives
  });
});

describe("Rhythm streak · best streak and window", () => {
  const HOJE = "2026-09-03";

  it("the best streak remembers a past peak, even with the current one at zero", () => {
    const slots = [todoDia("a")];
    const vinte = dias(HOJE, 20);
    // 6 complete days long ago, one miss, and then nothing
    const done = marcas(vinte.slice(0, 6).map((d) => [d, ["a"]] as [string, string[]]));
    const r = calcular(slots, done, HOJE);
    expect(r.best).toBe(6);
    expect(r.current).toBe(0);
  });

  it("the window limits the scan: a streak older than it appears truncated", () => {
    const slots = [todoDia("a")];
    const cem = dias(HOJE, 100);
    const done = marcas(cem.map((d) => [d, ["a"]] as [string, string[]]));
    expect(calcular(slots, done, HOJE, 7).current).toBe(7);
  });

  it("old account with history: rebuilds the past from the keys alone, without a new table", () => {
    const slots = [todoDia("a"), todoDia("b")];
    const trinta = dias(HOJE, 30);
    const done = marcas(trinta.map((d) => [d, ["a", "b"]] as [string, string[]]));
    const r = calcular(slots, done, HOJE, 30);
    expect(r.current).toBe(30);
    expect(r.best).toBe(30);
  });
});

describe("Rhythm streak · determinism and time zone", () => {
  it("the same input gives the same result: the calculation does not look at the clock", () => {
    const slots = [todoDia("a")];
    const done = marcas(dias("2026-09-03", 3).map((d) => [d, ["a"]] as [string, string[]]));
    const um = calcular(slots, done, "2026-09-03");
    const dois = calcular(slots, done, "2026-09-03");
    expect(um).toEqual(dois);
  });

  it("the CALLER says what day today is: rolling the day changes the result, and only that", () => {
    const slots = [todoDia("a")];
    // checked through 02/09. On 02/09 the streak counts the day itself; on 03/09 it still holds (an open today does
    // not break) and stays 2: the new day has not closed yet.
    const done = marcas([
      ["2026-09-01", ["a"]],
      ["2026-09-02", ["a"]],
    ]);
    expect(calcular(slots, done, "2026-09-02").current).toBe(2);
    expect(calcular(slots, done, "2026-09-03").current).toBe(2);
    // and the next day with nothing checked, then the streak has dropped
    expect(calcular(slots, done, "2026-09-04").current).toBe(0);
  });
});

describe("Rhythm week", () => {
  it("separates rest, future, completion and partial progress without calling the future a failure", () => {
    const slots: RhythmStreakSlot[] = [
      { itemId: "a", dow: [1] },
      { itemId: "b", dow: [1] },
    ];
    const done = marcas([["2026-09-14", ["a"]]]);
    expect(rhythmDayProgress(FONTE, slots, done, "2026-09-13", "2026-09-15").state).toBe("rest");
    expect(rhythmDayProgress(FONTE, slots, done, "2026-09-14", "2026-09-15")).toMatchObject({
      state: "partial",
      programmed: 2,
      done: 1,
    });
    expect(rhythmDayProgress(FONTE, slots, done, "2026-09-16", "2026-09-15").state).toBe("future");
  });
});

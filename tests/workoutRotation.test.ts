// Treino em sequência (#90 C1, C2): dias de treino e mais de uma sessão no mesmo dia.
import { describe, expect, it } from "vitest";
import { makeSameDaySessionAnchor, workoutForDate, workoutSequenceIndex } from "../shared/workout";
import type { Source, SourceItem } from "../shared/types";

const item = (id: string, position: number) =>
  ({ id, title: id.toUpperCase(), position, hidden: 0, payload: {} }) as unknown as SourceItem;
const items = [item("a", 0), item("b", 1), item("c", 2)];
const source = (config: Record<string, unknown> = {}) =>
  ({ id: "w", hidden: 0, config: { mode: "sequence", ...config } }) as unknown as Source;
const day = (iso: string) => new Date(`${iso}T12:00:00`);
const key = (iso: string, id: string) => `w|${iso}|${id}`;

describe("dias de treino da sequência", () => {
  it("o Hoje só cobra treino nos dias escolhidos, e a ordem segue por sessão feita", () => {
    const src = source({ training_days: [1, 3, 5] }); // seg, qua, sex
    const done = new Set([key("2026-11-02", "a")]); // segunda: A
    expect(workoutForDate(src, items, done, day("2026-11-03"))).toEqual([]); // terça: livre
    expect(workoutForDate(src, items, done, day("2026-11-04")).map((l) => l.item.id)).toEqual(["b"]); // quarta: B
    expect(
      workoutForDate(src, items, new Set([...done, key("2026-11-03", "b")]), day("2026-11-03")).map((l) => l.done),
    ).toEqual([true]); // feito fora do dia aparece
    expect(workoutForDate(source(), items, done, day("2026-11-03")).map((l) => l.item.id)).toEqual(["b"]); // sem dias: todo dia
  });
});

describe("segunda sessão no mesmo dia", () => {
  it("a seguinte vira a atual hoje e, no dia seguinte, a volta conta as duas", () => {
    const done = new Set([key("2026-11-02", "a")]);
    const anchored = source({ rotation_anchor: makeSameDaySessionAnchor("w", done, day("2026-11-02"), "b") });
    expect(workoutSequenceIndex(anchored, items, done, day("2026-11-02"))).toBe(1); // hoje: B
    const both = new Set([...done, key("2026-11-02", "b")]);
    expect(workoutForDate(anchored, items, both, day("2026-11-02"))[0]).toMatchObject({ letter: "B", done: true });
    expect(workoutSequenceIndex(anchored, items, both, day("2026-11-03"))).toBe(2); // amanhã: C
    expect(workoutSequenceIndex(anchored, items, done, day("2026-11-03"))).toBe(1); // B não feito: segue B
  });

  it("sem âncora de sessões, duas marcas no mesmo dia continuam contando como um dia", () => {
    const legacy = new Set([key("2026-11-02", "a"), key("2026-11-02", "b")]);
    expect(workoutSequenceIndex(source(), items, legacy, day("2026-11-03"))).toBe(1);
  });
});

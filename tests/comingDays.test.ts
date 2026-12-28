// tests/comingDays.test.ts — "Próximos dias": o que entra, até quando, e com a mesma chave da página de origem.
import { describe, expect, it } from "vitest";
import { comingCandidates, getItemsForDate } from "../shared/engines";
import type { Source, SourceItem } from "../shared/types";

const item = (id: string, payload: Record<string, unknown>, hidden = false) =>
  ({ id, title: id, payload, position: 0, hidden }) as unknown as SourceItem;
const day = new Date(2026, 11, 27);
const ids = (source: Source, items: SourceItem[]) => comingCandidates(source, items, day).map((line) => line.item_id);

describe("próximos dias", () => {
  it("tarefa entra pelo prazo, de amanhã até 14 dias", () => {
    const tasks = { id: "t", type: "tasks", hidden: false, config: {} } as unknown as Source;
    expect(
      ids(tasks, [
        item("hoje", { deadline: "2026-12-27" }),
        item("amanha", { deadline: "2026-12-28" }),
        item("limite", { deadline: "2027-01-10" }),
        item("fora", { deadline: "2027-01-11" }),
        item("para-depois", { deadline: "2026-12-30", later: true }),
        item("so-data", { date: "2026-12-30" }),
        item("lixeira", { deadline: "2026-12-30", state: "trashed" }),
        item("serie", { deadline: "2026-12-30", date: "2026-12-27", recurrence: { frequency: "daily", interval: 1 } }),
        item("lixo", { deadline: "2026-12-9x" }),
        item("oculta", { deadline: "2026-12-30" }, true),
      ]),
    ).toEqual(["amanha", "limite", "para-depois"]);
  });

  it("Estudos entra só com prova ou entrega, pelo período da data da prova", () => {
    const planner = {
      id: "p",
      type: "planner",
      hidden: false,
      config: {
        periods: [
          { id: "a", label: "A", start: "2026-08-01", end: "2026-12-31" },
          { id: "b", label: "B", start: "2027-01-02", end: "2027-06-30" },
        ],
        disciplines: [
          { key: "va", label: "VA", color: "#111", period: "a" },
          { key: "nb", label: "NB", color: "#222", period: "b" },
        ],
      },
    } as unknown as Source;
    const items = [
      item("prova", { date: "2026-12-29", discipline: "va", exam: true }),
      item("revisao", { date: "2026-12-29", discipline: "va" }),
      item("proximo-semestre", { date: "2027-01-05", discipline: "nb", exam: true }),
      item("semestre-passado", { date: "2027-01-05", discipline: "va", exam: true }),
      item("sem-disciplina", { date: "2027-01-05", exam: true }),
    ];
    expect(ids(planner, items)).toEqual(["prova", "proximo-semestre", "sem-disciplina"]);
    // Entregar antes vale para o próprio dia: a chave é a mesma que o Hoje usa quando a data chega.
    expect(comingCandidates(planner, items, day)[0]!.source_key).toBe(
      getItemsForDate(planner, items, new Date(2026, 11, 29))[0]!.source_key,
    );
    expect(comingCandidates({ ...planner, hidden: true } as Source, items, day)).toEqual([]);
  });
});

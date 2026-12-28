// tests/planner.test.ts — o motor de agendamento do Estudos (geração de datas). Puro.
import { describe, it, expect } from "vitest";
import {
  planDates,
  addDays,
  SPACED_OFFSETS,
  spacedLabel,
  revOf,
  trimToExam,
  studySeriesDates,
} from "../shared/planner";

describe("EST-03 · o contador e a gravação usam as mesmas datas", () => {
  it("corta a série na prova já cadastrada da matéria, igual ao que é gravado", () => {
    const exam = { payload: { exam: true, discipline: "bio", date: "2026-11-09" } } as unknown as SourceItem;
    const cfg = { mode: "weekly" as const, weekdays: [1, 3, 5] };
    const dates = studySeriesDates("2026-10-28", cfg, [exam], "bio");
    expect(dates.every((d, i) => i === 0 || d <= "2026-11-09")).toBe(true);
    expect(dates).toEqual(trimToExam(planDates("2026-10-28", cfg), "2026-11-09"));
    // outra matéria não é cortada pela prova de biologia
    expect(studySeriesDates("2026-10-28", cfg, [exam], "hist")).toEqual(planDates("2026-10-28", cfg));
  });
});
import type { SourceItem } from "../shared/types";

describe("planDates — geração de datas do cadastro de Estudos", () => {
  it("supports an explicit long period and user-selected review intervals", () => {
    expect(planDates("2028-01-01", { mode: "spaced", reviewOffsets: [0, 1, 7, 30], endDate: "2028-01-15" })).toEqual([
      "2028-01-01",
      "2028-01-02",
      "2028-01-08",
    ]);
    expect(planDates("2028-01-01", { mode: "everyN", everyN: 7, endDate: "2028-12-31" })).toHaveLength(53);
    expect(planDates("2028-01-01", { mode: "once", endDate: "2027-12-31" })).toEqual([]);
  });
  it("uma vez → só a data de início", () => {
    expect(planDates("2026-07-13", { mode: "once" })).toEqual(["2026-07-13"]);
  });

  it("revisão espaçada → estudo + 5 revisões em D+1/D+3/D+7/D+14/D+30", () => {
    const d = planDates("2026-07-13", { mode: "spaced" });
    expect(d).toEqual(["2026-07-13", "2026-07-14", "2026-07-16", "2026-07-20", "2026-07-27", "2026-08-12"]);
    expect(d.length).toBe(SPACED_OFFSETS.length); // 6
  });

  it("a cada N dias → começa no início, passo N, limitado à janela", () => {
    const d = planDates("2026-07-13", { mode: "everyN", everyN: 3 });
    expect(d[0]).toBe("2026-07-13");
    expect(d[1]).toBe("2026-07-16");
    expect(d[2]).toBe("2026-07-19");
    // dentro de ~8 semanas, sem explodir
    expect(d.length).toBeGreaterThan(3);
    expect(d.length).toBeLessThanOrEqual(40);
  });

  it("toda semana (seg/qua/sex) → só cai nesses dias-da-semana", () => {
    // 2026-07-13 é uma segunda-feira (dow 1)
    const d = planDates("2026-07-13", { mode: "weekly", weekdays: [1, 3, 5] });
    const dows = d.map((iso) => {
      const [y, m, dd] = iso.split("-").map(Number);
      return new Date(y!, m! - 1, dd!, 12).getDay();
    });
    expect(new Set(dows)).toEqual(new Set([1, 3, 5]));
    expect(d[0]).toBe("2026-07-13"); // a própria segunda
    expect(d[1]).toBe("2026-07-15"); // quarta
    expect(d[2]).toBe("2026-07-17"); // sexta
  });

  it("weekly sem dias escolhidos → cai só no início (nunca vazio)", () => {
    expect(planDates("2026-07-13", { mode: "weekly", weekdays: [] })).toEqual(["2026-07-13"]);
  });

  it("addDays atravessa mês e ano corretamente", () => {
    expect(addDays("2026-07-13", 30)).toBe("2026-08-12");
    expect(addDays("2026-12-25", 10)).toBe("2027-01-04");
  });
});

describe("spacedLabel — sussurro 'd+N' da revisão (FE3: metacognição no Hoje)", () => {
  it("o dia 0 (estudo) e índices fora da série não têm rótulo", () => {
    expect(spacedLabel(0)).toBe("");
    expect(spacedLabel(99)).toBe("");
  });
  it("cada índice mapeia no intervalo consagrado", () => {
    expect(spacedLabel(1)).toBe("d+1");
    expect(spacedLabel(2)).toBe("d+3");
    expect(spacedLabel(3)).toBe("d+7");
    expect(spacedLabel(4)).toBe("d+14");
    expect(spacedLabel(5)).toBe("d+30");
  });
  it("o índice de rev bate com a posição em SPACED_OFFSETS", () => {
    // rev.i gravado no cadastro (1…5) é justamente o índice em SPACED_OFFSETS.
    for (let i = 1; i < SPACED_OFFSETS.length; i++) {
      expect(spacedLabel(i)).toBe(`d+${SPACED_OFFSETS[i]}`);
    }
  });
});

describe("revOf — lê a revisão embutida no item (fonte única p/ página e Hoje)", () => {
  const mk = (payload: Record<string, unknown>): SourceItem => ({
    id: "x",
    source_id: "s",
    user_id: "u",
    kind: "study",
    title: "t",
    payload,
    position: 0,
    hidden: false,
  });
  it("item sem rev → null (não é revisão)", () => {
    expect(revOf(mk({ date: "2026-07-13" }))).toBeNull();
    expect(revOf(mk({ date: "2026-07-13", rev: null }))).toBeNull();
    expect(revOf(mk({ date: "2026-07-13", rev: {} }))).toBeNull();
  });
  it("item de revisão → { i, of }", () => {
    expect(revOf(mk({ date: "2026-07-20", rev: { i: 3, of: 5 } }))).toEqual({ i: 3, of: 5 });
  });
  it("of ausente/inválido cai para 0 (nunca quebra o render)", () => {
    expect(revOf(mk({ rev: { i: 1 } }))).toEqual({ i: 1, of: 0 });
  });
});

describe("trimToExam — revisão que cai depois da prova é ruído", () => {
  it("corta as revisões posteriores à prova", () => {
    // estudo em 13/07, prova em 20/07: D+14 e D+30 caem depois e não servem pra nada
    const serie = planDates("2026-07-13", { mode: "spaced" });
    expect(trimToExam(serie, "2026-07-20")).toEqual(["2026-07-13", "2026-07-14", "2026-07-16", "2026-07-20"]);
  });

  it("mantém a revisão que cai NO DIA da prova (ainda dá tempo de revisar)", () => {
    expect(trimToExam(["2026-07-13", "2026-07-20"], "2026-07-20")).toEqual(["2026-07-13", "2026-07-20"]);
  });

  it("nunca corta o estudo em si, mesmo com a prova antes dele", () => {
    // prova amanhã: estudar hoje continua fazendo sentido; revisar daqui a 30 dias não
    const serie = planDates("2026-07-13", { mode: "spaced" });
    expect(trimToExam(serie, "2026-07-01")).toEqual(["2026-07-13"]);
  });

  it("sem prova cadastrada, a série sai inteira", () => {
    const serie = planDates("2026-07-13", { mode: "spaced" });
    expect(trimToExam(serie, null)).toEqual(serie);
  });

  it("não mexe em série de um item só", () => {
    expect(trimToExam(["2026-07-13"], "2026-07-01")).toEqual(["2026-07-13"]);
  });
});

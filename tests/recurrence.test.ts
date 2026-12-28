import { describe, it, expect } from "vitest";
import { expandSeries } from "@shared/recurrence";

const dates = (occ: { date: string }[]) => occ.map((o) => o.date);

describe("recurrence (CONTRACTS §7, ARCHITECTURE §12)", () => {
  it("evento único só aparece no dia, dentro da janela", () => {
    expect(dates(expandSeries("2026-06-27", null, "2026-06-01", "2026-06-30"))).toEqual(["2026-06-27"]);
    expect(dates(expandSeries("2026-07-05", null, "2026-06-01", "2026-06-30"))).toEqual([]);
  });

  it("daily com interval respeita o passo", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily", interval: 2 }, "2026-06-01", "2026-06-07");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-03", "2026-06-05", "2026-06-07"]);
  });

  it("weekly byDays gera os dias certos", () => {
    // junho/2026: 1=seg. byDays seg(1)+qua(3).
    const occ = expandSeries("2026-06-01", { freq: "weekly", byDays: [1, 3] }, "2026-06-01", "2026-06-10");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-03", "2026-06-08", "2026-06-10"]);
  });

  it("count limita o total de ocorrências da regra", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily", count: 3 }, "2026-06-01", "2026-06-30");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);
  });

  it("until é inclusivo", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily", until: "2026-06-03" }, "2026-06-01", "2026-06-30");
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);
  });

  it("exceção 'cancel' remove só aquele dia (sem reorganizar a série)", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily" }, "2026-06-01", "2026-06-04", [
      { original_date: "2026-06-02", action: "cancel" },
    ]);
    expect(dates(occ)).toEqual(["2026-06-01", "2026-06-03", "2026-06-04"]);
  });

  it("exceção 'modify' marca o dia como modificado sem removê-lo", () => {
    const occ = expandSeries("2026-06-01", { freq: "daily" }, "2026-06-01", "2026-06-03", [
      { original_date: "2026-06-02", action: "modify" },
    ]);
    expect(occ.find((o) => o.date === "2026-06-02")?.modified).toBe(true);
  });

  it("monthly mantém o dia-do-mês", () => {
    const occ = expandSeries("2026-01-15", { freq: "monthly" }, "2026-01-01", "2026-04-30");
    expect(dates(occ)).toEqual(["2026-01-15", "2026-02-15", "2026-03-15", "2026-04-15"]);
  });

  it("yearly repete no mesmo mês/dia a cada ano (aniversário)", () => {
    const occ = expandSeries("2026-03-14", { freq: "yearly" }, "2026-01-01", "2029-12-31");
    expect(dates(occ)).toEqual(["2026-03-14", "2027-03-14", "2028-03-14", "2029-03-14"]);
  });

  it("yearly com interval pula anos", () => {
    const occ = expandSeries("2026-06-10", { freq: "yearly", interval: 2 }, "2026-01-01", "2031-12-31");
    expect(dates(occ)).toEqual(["2026-06-10", "2028-06-10", "2030-06-10"]);
  });

  it("yearly count limita o total", () => {
    const occ = expandSeries("2026-05-01", { freq: "yearly", count: 3 }, "2026-01-01", "2040-12-31");
    expect(dates(occ)).toEqual(["2026-05-01", "2027-05-01", "2028-05-01"]);
  });

  it("yearly until é inclusivo", () => {
    const occ = expandSeries("2026-05-01", { freq: "yearly", until: "2028-05-01" }, "2026-01-01", "2040-12-31");
    expect(dates(occ)).toEqual(["2026-05-01", "2027-05-01", "2028-05-01"]);
  });

  it("29/fev cai em 28/fev nos anos não-bissextos (bissexto mantém 29)", () => {
    // 2024 e 2028 são bissextos; 2025/2026/2027 não são.
    const occ = expandSeries("2024-02-29", { freq: "yearly" }, "2024-01-01", "2028-12-31");
    expect(dates(occ)).toEqual(["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
  });

  it("aniversário 28/fev NÃO vira 29 num ano bissexto (não confundir com o caso 29)", () => {
    const occ = expandSeries("2026-02-28", { freq: "yearly" }, "2026-01-01", "2028-12-31");
    expect(dates(occ)).toEqual(["2026-02-28", "2027-02-28", "2028-02-28"]);
  });

  it("ocorrência movida aparece no dia novo, guarda o original e respeita a janela", () => {
    const weekly = { freq: "weekly" as const, byDays: [1] }; // segundas a partir de 2026-11-02
    const moved = [{ original_date: "2026-11-09", action: "modify" as const, moved_to: "2026-11-12" }];
    const inNov = expandSeries("2026-11-02", weekly, "2026-11-01", "2026-11-30", moved);
    expect(dates(inNov)).toEqual(["2026-11-02", "2026-11-12", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(inNov.find((o) => o.date === "2026-11-12")).toEqual({
      date: "2026-11-12",
      original_date: "2026-11-09",
      modified: true,
    });
    // A janela só com o dia novo traz a ocorrência; a só com o dia original não traz.
    expect(dates(expandSeries("2026-11-02", weekly, "2026-11-12", "2026-11-12", moved))).toEqual(["2026-11-12"]);
    expect(dates(expandSeries("2026-11-02", weekly, "2026-11-09", "2026-11-09", moved))).toEqual([]);
    // Mover não muda a contagem da regra nem as outras ocorrências.
    const counted = expandSeries("2026-11-02", { ...weekly, count: 3 }, "2026-11-01", "2026-12-31", moved);
    expect(dates(counted)).toEqual(["2026-11-02", "2026-11-12", "2026-11-16"]);
    // Uma data nova num dia que a regra não gerou não cria ocorrência sozinha.
    expect(
      dates(
        expandSeries("2026-11-02", weekly, "2026-11-01", "2026-11-30", [
          { original_date: "2026-11-10", action: "modify", moved_to: "2026-11-11" },
        ]),
      ),
    ).not.toContain("2026-11-11");
  });
});

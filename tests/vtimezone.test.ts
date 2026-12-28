import { describe, expect, it } from "vitest";
import { vtimezoneBlock } from "@shared/vtimezone";

// Extrai as linhas de uma observância (entre BEGIN:kind e END:kind, exclusive) de um bloco já gerado.
function observance(lines: string[], kind: "STANDARD" | "DAYLIGHT"): string[] {
  const begin = lines.indexOf(`BEGIN:${kind}`);
  const end = lines.indexOf(`END:${kind}`);
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(begin);
  return lines.slice(begin + 1, end);
}

function fieldValue(fields: string[], name: string): string | undefined {
  return fields.find((line) => line.startsWith(`${name}:`))?.slice(name.length + 1);
}

// Todo BEGIN: tem que ter o END: correspondente, na ordem certa (pilha).
function assertBalanced(lines: string[]) {
  const stack: string[] = [];
  for (const line of lines) {
    if (line.startsWith("BEGIN:")) stack.push(line.slice("BEGIN:".length));
    else if (line.startsWith("END:")) expect(stack.pop()).toBe(line.slice("END:".length));
  }
  expect(stack).toEqual([]);
}

describe("vtimezoneBlock", () => {
  it("emite uma única observância STANDARD pro Brasil, sem horário de verão", () => {
    const lines = vtimezoneBlock("America/Sao_Paulo", 2026, 2027)!;
    expect(lines[0]).toBe("BEGIN:VTIMEZONE");
    expect(lines.at(-1)).toBe("END:VTIMEZONE");
    expect(lines).toContain("TZID:America/Sao_Paulo");
    expect(lines.filter((l) => l === "BEGIN:STANDARD")).toHaveLength(1);
    expect(lines.some((l) => l === "BEGIN:DAYLIGHT")).toBe(false);

    const standard = observance(lines, "STANDARD");
    expect(fieldValue(standard, "TZOFFSETFROM")).toBe("-0300");
    expect(fieldValue(standard, "TZOFFSETTO")).toBe("-0300");
    assertBalanced(lines);
  });

  it("emite DAYLIGHT e STANDARD pra Lisboa, com os offsets nas direções certas", () => {
    const lines = vtimezoneBlock("Europe/Lisbon", 2026, 2026)!;

    const daylight = observance(lines, "DAYLIGHT");
    expect(fieldValue(daylight, "TZOFFSETFROM")).toBe("+0000");
    expect(fieldValue(daylight, "TZOFFSETTO")).toBe("+0100");

    const standard = observance(lines, "STANDARD");
    expect(fieldValue(standard, "TZOFFSETFROM")).toBe("+0100");
    expect(fieldValue(standard, "TZOFFSETTO")).toBe("+0000");

    assertBalanced(lines);
  });

  it("emite -0500/-0400 pra Nova York em 2026 (padrão e horário de verão)", () => {
    const lines = vtimezoneBlock("America/New_York", 2026, 2026)!;

    const daylight = observance(lines, "DAYLIGHT");
    expect(fieldValue(daylight, "TZOFFSETFROM")).toBe("-0500");
    expect(fieldValue(daylight, "TZOFFSETTO")).toBe("-0400");

    const standard = observance(lines, "STANDARD");
    expect(fieldValue(standard, "TZOFFSETFROM")).toBe("-0400");
    expect(fieldValue(standard, "TZOFFSETTO")).toBe("-0500");

    assertBalanced(lines);
  });

  it("não quebra com offset de minutos não-redondos (Índia, +0530)", () => {
    const lines = vtimezoneBlock("Asia/Kolkata", 2026, 2026)!;
    expect(lines.some((l) => l === "BEGIN:DAYLIGHT")).toBe(false);
    const standard = observance(lines, "STANDARD");
    expect(fieldValue(standard, "TZOFFSETFROM")).toBe("+0530");
    expect(fieldValue(standard, "TZOFFSETTO")).toBe("+0530");
    assertBalanced(lines);
  });

  it("devolve null pra fuso inválido, sem lançar", () => {
    expect(vtimezoneBlock("Nao/Existe", 2026, 2026)).toBeNull();
  });

  // O DTSTART de uma observância é lido com o TZOFFSETFROM — a virada vista de ANTES dela
  // (RFC 5545 §3.6.5). É meia página de RFC e uma hora inteira de diferença: formatar o instante
  // da transição pelo próprio fuso devolve o lado de CHEGADA e desloca a observância em 1h,
  // errando qualquer evento marcado dentro dessa janela. Google e Apple emitem o lado de partida.
  it("o DTSTART da observância usa o offset de PARTIDA, não o de chegada", () => {
    const ny = vtimezoneBlock("America/New_York", 2026, 2026)!;
    // 2º domingo de março de 2026: o relógio marca 2h (EST) e pula pras 3h (EDT) → 2h, não 3h
    expect(fieldValue(observance(ny, "DAYLIGHT"), "DTSTART")).toBe("20260308T020000");
    // 1º domingo de novembro: marca 2h (EDT) e volta pra 1h (EST) → 2h
    expect(fieldValue(observance(ny, "STANDARD"), "DTSTART")).toBe("20261101T020000");

    // Lisboa vira às 01:00 UTC: entrando, é 1h local (UTC+0); saindo, 2h local (UTC+1)
    const lisbon = vtimezoneBlock("Europe/Lisbon", 2026, 2026)!;
    expect(fieldValue(observance(lisbon, "DAYLIGHT"), "DTSTART")).toBe("20260329T010000");
    expect(fieldValue(observance(lisbon, "STANDARD"), "DTSTART")).toBe("20261025T020000");
  });

  it("um intervalo de vários anos acumula várias datas em RDATE", () => {
    const lines = vtimezoneBlock("Europe/Lisbon", 2024, 2028)!;
    const daylight = observance(lines, "DAYLIGHT");
    const rdate = fieldValue(daylight, "RDATE");
    expect(rdate).toBeDefined();
    // 5 anos de virada de horário de verão: 1 vai pro DTSTART, o resto (>= 3) pro RDATE.
    expect(rdate!.split(",").length).toBeGreaterThanOrEqual(3);
    assertBalanced(lines);
  });
});

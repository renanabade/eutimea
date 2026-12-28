import { describe, expect, it } from "vitest";
import { vtimezoneBlock } from "@shared/vtimezone";

// Extracts the lines of one observance (between BEGIN:kind and END:kind, exclusive) from an already generated
// block.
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

// Every BEGIN: must have its matching END:, in the right order (stack).
function assertBalanced(lines: string[]) {
  const stack: string[] = [];
  for (const line of lines) {
    if (line.startsWith("BEGIN:")) stack.push(line.slice("BEGIN:".length));
    else if (line.startsWith("END:")) expect(stack.pop()).toBe(line.slice("END:".length));
  }
  expect(stack).toEqual([]);
}

describe("vtimezoneBlock", () => {
  it("emits a single STANDARD observance for Brazil, without daylight saving time", () => {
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

  it("emits DAYLIGHT and STANDARD for Lisbon, with offsets in the right directions", () => {
    const lines = vtimezoneBlock("Europe/Lisbon", 2026, 2026)!;

    const daylight = observance(lines, "DAYLIGHT");
    expect(fieldValue(daylight, "TZOFFSETFROM")).toBe("+0000");
    expect(fieldValue(daylight, "TZOFFSETTO")).toBe("+0100");

    const standard = observance(lines, "STANDARD");
    expect(fieldValue(standard, "TZOFFSETFROM")).toBe("+0100");
    expect(fieldValue(standard, "TZOFFSETTO")).toBe("+0000");

    assertBalanced(lines);
  });

  it("emits -0500/-0400 for New York in 2026 (standard and daylight time)", () => {
    const lines = vtimezoneBlock("America/New_York", 2026, 2026)!;

    const daylight = observance(lines, "DAYLIGHT");
    expect(fieldValue(daylight, "TZOFFSETFROM")).toBe("-0500");
    expect(fieldValue(daylight, "TZOFFSETTO")).toBe("-0400");

    const standard = observance(lines, "STANDARD");
    expect(fieldValue(standard, "TZOFFSETFROM")).toBe("-0400");
    expect(fieldValue(standard, "TZOFFSETTO")).toBe("-0500");

    assertBalanced(lines);
  });

  it("does not break with non-round minute offsets (India, +0530)", () => {
    const lines = vtimezoneBlock("Asia/Kolkata", 2026, 2026)!;
    expect(lines.some((l) => l === "BEGIN:DAYLIGHT")).toBe(false);
    const standard = observance(lines, "STANDARD");
    expect(fieldValue(standard, "TZOFFSETFROM")).toBe("+0530");
    expect(fieldValue(standard, "TZOFFSETTO")).toBe("+0530");
    assertBalanced(lines);
  });

  it("returns null for an invalid time zone, without throwing", () => {
    expect(vtimezoneBlock("Nao/Existe", 2026, 2026)).toBeNull();
  });

  // The DTSTART of an observance is read with TZOFFSETFROM: the transition as seen from BEFORE it (RFC 5545
  // §3.6.5). It is half a page of RFC and a whole hour of difference: formatting the transition instant with the
  // zone itself returns the ARRIVAL side and shifts the observance by 1h, getting wrong any event scheduled inside
  // that window. Google and Apple emit the departure side.
  it("the observance DTSTART uses the DEPARTURE offset, not the arrival one", () => {
    const ny = vtimezoneBlock("America/New_York", 2026, 2026)!;
    // 2nd Sunday of March 2026: the clock shows 2am (EST) and jumps to 3am (EDT) → 2am, not 3am
    expect(fieldValue(observance(ny, "DAYLIGHT"), "DTSTART")).toBe("20260308T020000");
    // 1st Sunday of November: shows 2am (EDT) and goes back to 1am (EST) → 2am
    expect(fieldValue(observance(ny, "STANDARD"), "DTSTART")).toBe("20261101T020000");

    // Lisbon switches at 01:00 UTC: going in, it is 1am local (UTC+0); going out, 2am local (UTC+1)
    const lisbon = vtimezoneBlock("Europe/Lisbon", 2026, 2026)!;
    expect(fieldValue(observance(lisbon, "DAYLIGHT"), "DTSTART")).toBe("20260329T010000");
    expect(fieldValue(observance(lisbon, "STANDARD"), "DTSTART")).toBe("20261025T020000");
  });

  it("a multi-year range accumulates several dates in RDATE", () => {
    const lines = vtimezoneBlock("Europe/Lisbon", 2024, 2028)!;
    const daylight = observance(lines, "DAYLIGHT");
    const rdate = fieldValue(daylight, "RDATE");
    expect(rdate).toBeDefined();
    // 5 years of daylight saving transitions: 1 goes to DTSTART, the rest (>= 3) to RDATE.
    expect(rdate!.split(",").length).toBeGreaterThanOrEqual(3);
    assertBalanced(lines);
  });
});

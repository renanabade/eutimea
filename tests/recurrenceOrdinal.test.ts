// tests/recurrenceOrdinal.test.ts — regras de .ics e do Google que antes não cabiam (#75):
// "2ª terça do mês", "última sexta", "dia 15", "último dia do mês" e "4ª quinta de novembro".
import { describe, expect, it } from "vitest";
import { expandSeries, formatRrule, parseRrule } from "../shared/recurrence";
import { parseIcs, serializeIcs } from "../shared/ics";

const dates = (start: string, value: string, from: string, to: string) =>
  expandSeries(start, parseRrule(value).rule, from, to).map((o) => o.date);

describe("RRULE com ordinal, dia do mês e mês", () => {
  it("2ª terça do mês", () => {
    expect(dates("2026-11-10", "FREQ=MONTHLY;BYDAY=2TU", "2026-11-01", "2027-02-28")).toEqual([
      "2026-11-10",
      "2026-12-08",
      "2027-01-12",
      "2027-02-09",
    ]);
  });

  it("última sexta do mês, a cada 2 meses", () => {
    expect(dates("2026-11-27", "FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR", "2026-11-01", "2027-03-31")).toEqual([
      "2026-11-27",
      "2027-01-29",
      "2027-03-26",
    ]);
  });

  it("dia 15 e último dia do mês", () => {
    expect(dates("2026-11-15", "FREQ=MONTHLY;BYMONTHDAY=15,-1", "2026-11-01", "2027-02-28")).toEqual([
      "2026-11-15",
      "2026-11-30",
      "2026-12-15",
      "2026-12-31",
      "2027-01-15",
      "2027-01-31",
      "2027-02-15",
      "2027-02-28",
    ]);
  });

  it("4ª quinta de novembro, todo ano", () => {
    expect(dates("2026-11-26", "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH", "2026-01-01", "2028-12-31")).toEqual([
      "2026-11-26",
      "2027-11-25",
      "2028-11-23",
    ]);
  });

  it("ida e volta pelo texto da regra, como o Google e o .ics gravam", () => {
    for (const value of [
      "FREQ=MONTHLY;BYDAY=2TU",
      "FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR;COUNT=6",
      "FREQ=YEARLY;BYDAY=4TH;BYMONTH=11",
      "FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20271231",
    ]) {
      const { rule, supported } = parseRrule(value);
      expect(supported).toBe(true);
      expect(parseRrule(formatRrule(rule!)).rule).toEqual(rule);
    }
    expect(formatRrule(parseRrule("FREQ=MONTHLY;BYDAY=2TU;UNTIL=20271231").rule!, "T235959Z")).toBe(
      "FREQ=MONTHLY;BYDAY=2TU;UNTIL=20271231T235959Z",
    );
  });

  it("o que ainda não cabe continua marcado como não suportado", () => {
    expect(parseRrule("FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU,WE,TH,FR").supported).toBe(false);
    expect(parseRrule("FREQ=WEEKLY;BYDAY=2TU").supported).toBe(false);
    expect(parseRrule("FREQ=HOURLY").supported).toBe(false);
  });

  it(".ics com ordinal entra com a regra e sai igual", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:a@x",
      "SUMMARY:Conselho",
      "DTSTART;VALUE=DATE:20261110",
      "RRULE:FREQ=MONTHLY;BYDAY=2TU",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const [event] = parseIcs(ics).events;
    expect(event!.issues).toEqual([]);
    expect(event!.recurrence).toEqual({ freq: "monthly", byWeekdayNth: [{ day: 2, nth: 2 }] });
    expect(serializeIcs([{ ...event!, exclusions: [] }], "x")).toContain("RRULE:FREQ=MONTHLY;BYDAY=2TU");
  });
});

describe("fuso com nome do Windows (Outlook)", () => {
  it("E. South America Standard Time é São Paulo", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:o@x",
      "SUMMARY:Reunião",
      "DTSTART;TZID=E. South America Standard Time:20261110T100000",
      "DTEND;TZID=E. South America Standard Time:20261110T110000",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseIcs(ics, "Europe/Lisbon").events[0]).toMatchObject({
      date: "2026-11-10",
      start_time: "13:00",
      end_time: "14:00",
    });
    expect(
      parseIcs(ics.replace(/E\. South America Standard Time/g, "Pacific Standard Time"), "America/Sao_Paulo").events[0],
    ).toMatchObject({ start_time: "15:00" });
  });
});

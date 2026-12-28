// tests/recurrenceOrdinal.test.ts: .ics and Google rules that did not fit before (#75): "2nd Tuesday of the month",
// "last Friday", "day 15", "last day of the month" and "4th Thursday of November".
import { describe, expect, it } from "vitest";
import { expandSeries, formatRrule, parseRrule } from "../shared/recurrence";
import { parseIcs, serializeIcs } from "../shared/ics";

const dates = (start: string, value: string, from: string, to: string) =>
  expandSeries(start, parseRrule(value).rule, from, to).map((o) => o.date);

describe("RRULE with ordinal, day of month and month", () => {
  it("2nd Tuesday of the month", () => {
    expect(dates("2026-11-10", "FREQ=MONTHLY;BYDAY=2TU", "2026-11-01", "2027-02-28")).toEqual([
      "2026-11-10",
      "2026-12-08",
      "2027-01-12",
      "2027-02-09",
    ]);
  });

  it("last Friday of the month, every 2 months", () => {
    expect(dates("2026-11-27", "FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR", "2026-11-01", "2027-03-31")).toEqual([
      "2026-11-27",
      "2027-01-29",
      "2027-03-26",
    ]);
  });

  it("day 15 and last day of the month", () => {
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

  it("4th Thursday of November, every year", () => {
    expect(dates("2026-11-26", "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH", "2026-01-01", "2028-12-31")).toEqual([
      "2026-11-26",
      "2027-11-25",
      "2028-11-23",
    ]);
  });

  it("round trip through the rule text, as Google and .ics write it", () => {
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

  it("what still does not fit stays marked as unsupported", () => {
    expect(parseRrule("FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU,WE,TH,FR").supported).toBe(false);
    expect(parseRrule("FREQ=WEEKLY;BYDAY=2TU").supported).toBe(false);
    expect(parseRrule("FREQ=HOURLY").supported).toBe(false);
  });

  it(".ics with ordinal imports with the rule and exports the same", () => {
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

describe("time zone with a Windows name (Outlook)", () => {
  it("E. South America Standard Time is São Paulo", () => {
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

import { describe, expect, it } from "vitest";
import { addIsoDays, crossesMidnight, endDateOf, isEmptyRange } from "@shared/eventTime";
import { serializeIcs, parseIcs } from "@shared/ics";

// --- Event that crosses midnight.
//
// The app rejected this in THREE layers at once (zod, Google pull, ICS import), consistent with each other but
// rejecting what RFC 5545 §3.6.1 allows: it only requires the end to be after the start AS AN INSTANT, never on the
// same date. Night shifts, New Year's Eve and a show ending at 00:30 exist.
//
// No migration was needed: without an end-date column, `end_time < start_time` already means "rolled into the next
// day", and the maximum representable duration stays automatically below 24h. ---

describe("eventTime · the semantics of crossing midnight", () => {
  it("crosses only with both times and an end STRICTLY earlier", () => {
    expect(crossesMidnight("23:00", "00:30")).toBe(true);
    expect(crossesMidnight("21:00", "06:00")).toBe(true);
    expect(crossesMidnight("09:00", "10:00")).toBe(false);
    // equal is zero duration, not a crossing
    expect(crossesMidnight("10:00", "10:00")).toBe(false);
    expect(crossesMidnight("23:00", null)).toBe(false);
    expect(crossesMidnight(null, "00:30")).toBe(false);
  });

  it("zero duration is the only interval that remains invalid", () => {
    expect(isEmptyRange("10:00", "10:00")).toBe(true);
    expect(isEmptyRange("23:00", "00:30")).toBe(false);
    expect(isEmptyRange("09:00", "10:00")).toBe(false);
    expect(isEmptyRange("09:00", null)).toBe(false);
  });

  it("the end date is the next one only when it crosses", () => {
    expect(endDateOf("2026-08-13", "23:00", "00:30")).toBe("2026-08-14");
    expect(endDateOf("2026-08-13", "09:00", "10:00")).toBe("2026-08-13");
    expect(endDateOf("2026-08-13", "09:00", null)).toBe("2026-08-13");
    // rolls over month and year without depending on time zone: it is calendar arithmetic
    expect(endDateOf("2026-08-31", "23:00", "00:30")).toBe("2026-09-01");
    expect(endDateOf("2026-12-31", "22:00", "02:00")).toBe("2027-01-01");
  });

  it("addIsoDays crosses month, year and leap year", () => {
    expect(addIsoDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addIsoDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addIsoDays("2028-02-28", 1)).toBe("2028-02-29"); // 2028 is a leap year
    expect(addIsoDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("ICS · the overnight event survives the round trip", () => {
  const virada = {
    uid: "plantao@example.com",
    title: "Plantão",
    location: null,
    date: "2026-08-13",
    start_time: "23:00",
    end_time: "00:30",
    all_day: false,
    recurrence: null,
    time_zone: "America/Sao_Paulo",
  };

  it("the DTEND goes out on the NEXT day", () => {
    const text = serializeIcs([virada], "Agenda", new Date("2026-08-01T12:00:00Z"));
    expect(text).toContain("DTSTART;TZID=America/Sao_Paulo:20260813T230000");
    // this was the bug: with the start date, the event ended 22h30 BEFORE starting
    expect(text).toContain("DTEND;TZID=America/Sao_Paulo:20260814T003000");
  });

  it("comes back from import with the same time and WITHOUT being flagged multi_day", () => {
    const text = serializeIcs([virada], "Agenda", new Date("2026-08-01T12:00:00Z"));
    const lido = parseIcs(text, "America/Sao_Paulo").events[0]!;
    expect(lido.date).toBe("2026-08-13");
    expect(lido.start_time).toBe("23:00");
    expect(lido.end_time).toBe("00:30");
    expect(lido.issues).not.toContain("multi_day");
  });

  it("a MULTI-day event is still rejected: the model does not represent that", () => {
    const doisDias = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:longo@example.com",
      "SUMMARY:Viagem",
      "DTSTART:20260813T090000",
      "DTEND:20260815T100000",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseIcs(doisDias, "America/Sao_Paulo").events[0]!.issues).toContain("multi_day");
  });

  it("more than 24h on the next day is also rejected (end LATER than the start)", () => {
    // 09:00 → 10:00 the next day is 25h: it fits in two dates, not in the model
    const vinteCinco = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:longo2@example.com",
      "SUMMARY:Maratona",
      "DTSTART:20260813T090000",
      "DTEND:20260814T100000",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseIcs(vinteCinco, "America/Sao_Paulo").events[0]!.issues).toContain("multi_day");
  });

  it("all-day keeps an exclusive DTEND, without becoming multi_day", () => {
    const diaInteiro = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:feriado@example.com",
      "SUMMARY:Feriado",
      "DTSTART;VALUE=DATE:20260813",
      "DTEND;VALUE=DATE:20260814",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const lido = parseIcs(diaInteiro, "America/Sao_Paulo").events[0]!;
    expect(lido.all_day).toBe(true);
    expect(lido.issues).not.toContain("multi_day");
  });
});

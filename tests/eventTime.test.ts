import { describe, expect, it } from "vitest";
import { addIsoDays, crossesMidnight, endDateOf, isEmptyRange } from "@shared/eventTime";
import { serializeIcs, parseIcs } from "@shared/ics";

// ---------------------------------------------------------------------------
// Evento que atravessa a meia-noite.
//
// O app recusava isso em TRÊS camadas de uma vez (zod, pull do Google, import de ICS) — coerente
// entre si, mas recusando o que a RFC 5545 §3.6.1 permite: ela só exige fim posterior ao início
// NO INSTANTE, jamais na mesma data. Plantão, virada de ano e show que acaba 00:30 existem.
//
// Não precisou de migration: sem coluna de data-fim, `end_time < start_time` já significa "virou
// o dia", e a duração máxima representável fica automaticamente abaixo de 24h.
// ---------------------------------------------------------------------------

describe("eventTime · a semântica de atravessar a meia-noite", () => {
  it("só atravessa com os dois horários e fim ESTRITAMENTE menor", () => {
    expect(crossesMidnight("23:00", "00:30")).toBe(true);
    expect(crossesMidnight("21:00", "06:00")).toBe(true);
    expect(crossesMidnight("09:00", "10:00")).toBe(false);
    // igual é duração zero, não travessia
    expect(crossesMidnight("10:00", "10:00")).toBe(false);
    expect(crossesMidnight("23:00", null)).toBe(false);
    expect(crossesMidnight(null, "00:30")).toBe(false);
  });

  it("duração zero é o único intervalo que continua inválido", () => {
    expect(isEmptyRange("10:00", "10:00")).toBe(true);
    expect(isEmptyRange("23:00", "00:30")).toBe(false);
    expect(isEmptyRange("09:00", "10:00")).toBe(false);
    expect(isEmptyRange("09:00", null)).toBe(false);
  });

  it("a data de fim é a seguinte só quando atravessa", () => {
    expect(endDateOf("2026-08-13", "23:00", "00:30")).toBe("2026-08-14");
    expect(endDateOf("2026-08-13", "09:00", "10:00")).toBe("2026-08-13");
    expect(endDateOf("2026-08-13", "09:00", null)).toBe("2026-08-13");
    // vira mês e vira ano sem depender de fuso: é aritmética de calendário
    expect(endDateOf("2026-08-31", "23:00", "00:30")).toBe("2026-09-01");
    expect(endDateOf("2026-12-31", "22:00", "02:00")).toBe("2027-01-01");
  });

  it("addIsoDays atravessa mês, ano e ano bissexto", () => {
    expect(addIsoDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addIsoDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addIsoDays("2028-02-28", 1)).toBe("2028-02-29"); // 2028 é bissexto
    expect(addIsoDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("ICS · o evento da virada sobrevive à ida e à volta", () => {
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

  it("o DTEND sai no dia SEGUINTE", () => {
    const text = serializeIcs([virada], "Agenda", new Date("2026-08-01T12:00:00Z"));
    expect(text).toContain("DTSTART;TZID=America/Sao_Paulo:20260813T230000");
    // o bug era este: com a data do início, o evento terminava 22h30 ANTES de começar
    expect(text).toContain("DTEND;TZID=America/Sao_Paulo:20260814T003000");
  });

  it("volta do import com a mesma hora e SEM ser marcado multi_day", () => {
    const text = serializeIcs([virada], "Agenda", new Date("2026-08-01T12:00:00Z"));
    const lido = parseIcs(text, "America/Sao_Paulo").events[0]!;
    expect(lido.date).toBe("2026-08-13");
    expect(lido.start_time).toBe("23:00");
    expect(lido.end_time).toBe("00:30");
    expect(lido.issues).not.toContain("multi_day");
  });

  it("evento de VÁRIOS dias continua recusado — isso o modelo não representa", () => {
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

  it("mais de 24h no dia seguinte também é recusado (fim MAIOR que o início)", () => {
    // 09:00 → 10:00 do dia seguinte são 25h: cabe em duas datas, não no modelo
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

  it("dia inteiro segue com DTEND exclusivo, sem virar multi_day", () => {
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

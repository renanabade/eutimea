// tests/reminders.test.ts: event reminder by email, end to end.
//
// Covers the three layers: the pure rule (shared/reminder.ts), the format that travels between apps (VALARM in
// shared/ics.ts) and the cron that actually sends (worker/reminders.ts), including what it promises NOT to do: not
// insist, not notify about the past, not wake anyone in the middle of the night.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { dueOccurrences, parseRemindDays, reminderDay, reminderWindow, shiftDay } from "@shared/reminder";
import { parseIcs, serializeIcs, remindDaysFromTrigger, triggerFromRemindDays } from "@shared/ics";
import { runReminders, localNow } from "../worker/reminders";
import { reminderEmail } from "../worker/lib/email";
import { APP_LOCALES } from "@/i18n";
import type { Env } from "../worker/env";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

// ---------------------------------------------------------------------------
// A regra pura
// ---------------------------------------------------------------------------
describe("reminder · when the reminder is due", () => {
  it("the lead time moves the firing day back", () => {
    expect(reminderDay("2026-08-10", 0)).toBe("2026-08-10");
    expect(reminderDay("2026-08-10", 1)).toBe("2026-08-09");
    expect(reminderDay("2026-08-10", 2)).toBe("2026-08-08");
  });

  it("crosses month and year boundaries without getting lost", () => {
    expect(reminderDay("2026-09-01", 2)).toBe("2026-08-30");
    expect(reminderDay("2027-01-01", 2)).toBe("2026-12-30");
    expect(shiftDay("2028-03-01", -1)).toBe("2028-02-29"); // bissexto
  });

  it("only the occurrence whose firing falls TODAY goes in", () => {
    const occurrences = ["2026-08-05", "2026-08-06", "2026-08-07", "2026-08-12"];
    expect(dueOccurrences("2026-08-05", { occurrences, remindDays: 0 })).toEqual(["2026-08-05"]);
    expect(dueOccurrences("2026-08-05", { occurrences, remindDays: 1 })).toEqual(["2026-08-06"]);
    expect(dueOccurrences("2026-08-05", { occurrences, remindDays: 2 })).toEqual(["2026-08-07"]);
  });

  it("an occurrence that has passed NEVER becomes a late email", () => {
    // with remind_days 0, an event from yesterday would have "fire yesterday", and even so it does not go out today
    expect(dueOccurrences("2026-08-05", { occurrences: ["2026-08-04"], remindDays: 0 })).toEqual([]);
    expect(dueOccurrences("2026-08-05", { occurrences: ["2026-07-01"], remindDays: 2 })).toEqual([]);
  });

  it("the window covers the largest offered lead time and nothing more", () => {
    expect(reminderWindow("2026-08-05")).toEqual({ from: "2026-08-05", to: "2026-08-07" });
  });

  it("only accepts the lead times the interface offers", () => {
    expect(parseRemindDays(0)).toBe(0);
    expect(parseRemindDays(2)).toBe(2);
    for (const lixo of [3, -1, 1.5, null, undefined, "1", NaN, {}]) {
      expect(parseRemindDays(lixo)).toBe(null);
    }
  });
});

// --- Time zone, the part that decides whether someone wakes to the phone at 3 a.m. ---
describe("reminder · firing is at 8h LOCAL (CONTRACTS §7)", () => {
  it("the same UTC hour is a different hour in each time zone", () => {
    const utcNoon = new Date("2026-08-05T12:00:00Z");
    expect(localNow(utcNoon, "UTC")!.hour).toBe(12);
    expect(localNow(utcNoon, "America/Sao_Paulo")!.hour).toBe(9); // UTC-3
    expect(localNow(utcNoon, "Asia/Tokyo")!.hour).toBe(21); // UTC+9
  });

  it("the local DAY also changes with the time zone: it is what decides the account's 'today'", () => {
    const lateUtc = new Date("2026-08-05T02:00:00Z");
    expect(localNow(lateUtc, "UTC")!.day).toBe("2026-08-05");
    expect(localNow(lateUtc, "America/Sao_Paulo")!.day).toBe("2026-08-04"); // still yesterday there
  });

  it("without a reliable time zone it does NOT invent one: returns null and the cron stays quiet", () => {
    const t = new Date("2026-08-05T12:00:00Z");
    // This test guards the 2026-08-14 decision. The old default was UTC, and UTC here is the wrong hour disguised
    // as fact: for a Brazilian account, "8h UTC" arrives at 5 a.m. If someone swaps this back to a fallback, it has
    // to be a CHOSEN and owned time zone.
    expect(localNow(t, null)).toBeNull(); // was never saved
    expect(localNow(t, "Nao/Existe")).toBeNull(); // saved but corrupted
  });
});

// --- VALARM: the reminder has to survive switching apps ---
describe("reminder · VALARM (RFC 5545) carries the reminder both ways", () => {
  it("writes the TRIGGER other apps understand", () => {
    expect(triggerFromRemindDays(0)).toBe("-PT0S");
    expect(triggerFromRemindDays(1)).toBe("-P1D");
    expect(triggerFromRemindDays(2)).toBe("-P2D");
  });

  it("reads other people's TRIGGER, approximating to the closest choice", () => {
    expect(remindDaysFromTrigger("-PT15M")).toBe(0); // Google's default becomes "on the day"
    expect(remindDaysFromTrigger("-PT0S")).toBe(0);
    expect(remindDaysFromTrigger("-PT10H")).toBe(0);
    expect(remindDaysFromTrigger("-P1D")).toBe(1);
    expect(remindDaysFromTrigger("-PT24H")).toBe(1);
    expect(remindDaysFromTrigger("-P2D")).toBe(2);
    expect(remindDaysFromTrigger("-P1W")).toBe(2); // farther than we offer: falls into the largest
  });

  it("an alarm AFTER the start is not a reminder of ours", () => {
    expect(remindDaysFromTrigger("PT30M")).toBe(null);
    expect(remindDaysFromTrigger("P1D")).toBe(null);
    expect(remindDaysFromTrigger("")).toBe(null);
    expect(remindDaysFromTrigger("nem duração é")).toBe(null);
  });

  it("round trip: exports with VALARM and reimports with the same reminder", () => {
    const ics = serializeIcs(
      [
        {
          uid: "e1@eutimea",
          title: "Dentista",
          date: "2026-08-10",
          start_time: "14:30",
          end_time: "15:30",
          all_day: false,
          recurrence: null,
          remind_days: 2,
        },
      ],
      "eutimea",
    );
    expect(ics).toContain("BEGIN:VALARM");
    expect(ics).toContain("TRIGGER:-P2D");
    expect(ics).toContain("END:VALARM");

    const back = parseIcs(ics);
    expect(back.events[0]!.remind_days).toBe(2);
    expect(back.events[0]!.title).toBe("Dentista"); // §8: the title comes back verbatim
  });

  it("an event without a reminder gets no VALARM at all", () => {
    const ics = serializeIcs(
      [
        {
          uid: "e2@eutimea",
          title: "Almoço",
          date: "2026-08-10",
          start_time: null,
          end_time: null,
          all_day: true,
          recurrence: null,
        },
      ],
      "eutimea",
    );
    expect(ics).not.toContain("VALARM");
    expect(parseIcs(ics).events[0]!.remind_days).toBe(null);
  });
});

// --- The email in ALL the product's languages ---
// The guard ties the template to the APP's language list (APP_LOCALES): when a seventh language comes in, this test
// breaks before someone receives a reminder half in pt and half in their language. Without it, the front end's i18n
// grows and the email silently falls behind, which is the kind of hole that only shows when the user complains.
describe("reminder · the email speaks the 6 product languages", () => {
  it("each language has its own subject and body, with no leftover Portuguese", () => {
    const assuntos = new Set<string>();
    for (const locale of APP_LOCALES) {
      for (const daysAhead of [0, 1, 2] as const) {
        const mail = reminderEmail({ title: "Dentista", date: "2026-08-10", time: "14:30", daysAhead }, locale);
        expect(mail.subject.trim().length).toBeGreaterThan(0);
        expect(mail.text.trim().length).toBeGreaterThan(0);
        expect(mail.text).toContain("Dentista"); // §8: title verbatim, never translated
        expect(mail.text).toContain("14:30");
        // no language may fall into its neighbor's text
        if (locale !== "pt") expect(mail.subject).not.toBe("Lembrete: Dentista");
      }
      assuntos.add(reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: 0 }, locale).subject);
    }
    expect(assuntos.size).toBe(APP_LOCALES.length); // 6 distinct subjects, one per language
  });

  it("the three lead times say different things in each language", () => {
    for (const locale of APP_LOCALES) {
      const frases = [0, 1, 2].map(
        (d) => reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: d as 0 | 1 | 2 }, locale).text,
      );
      expect(new Set(frases).size).toBe(3); // today / tomorrow / day after tomorrow
    }
  });

  // A language we do not speak falls back to ENGLISH, same as the front end (fallbackLng: "en"). Product decision
  // 2026-08-05: before, the worker fell back to Portuguese and was out of step with the interface.
  it("an unknown or missing language falls back to English, never to an empty body", () => {
    for (const lixo of ["ja", "zz", "", null, undefined]) {
      const mail = reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: 0 }, lixo);
      expect(mail.subject).toBe("Reminder: X");
      expect(mail.text).toContain("It's today.");
    }
  });

  it("an all-day event invents no time", () => {
    for (const locale of APP_LOCALES) {
      const mail = reminderEmail({ title: "X", date: "2026-08-10", time: null, daysAhead: 0 }, locale);
      expect(mail.text).not.toMatch(/\d{2}:\d{2}/);
    }
  });
});

// --- The route: saving and removing the choice ---
async function calendarSource(u: TestUser) {
  const r = await h.request(u.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}

describe("reminder · the choice is saved and removed", () => {
  it("creates with a reminder, reads it back, and removing is sending null", async () => {
    const u = await h.createUser("Agenda");
    const src = await calendarSource(u);
    const created = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Dentista",
      date: "2026-08-10",
      start_time: "14:30",
      end_time: "15:30",
      remind_days: 2,
    });
    expect(created.status).toBe(201);
    expect(created.json.event.remind_days).toBe(2);
    const id = created.json.event.id as string;

    const changed = await h.request(u.token, "PATCH", `/api/agenda/events/${id}`, { remind_days: 0 });
    expect(changed.status).toBe(200);
    expect(changed.json.event.remind_days).toBe(0);

    const removed = await h.request(u.token, "PATCH", `/api/agenda/events/${id}`, { remind_days: null });
    expect(removed.status).toBe(200);
    expect(removed.json.event.remind_days).toBe(null);
  });

  it("an event is born WITHOUT a reminder when nobody asks (the normal case)", async () => {
    const u = await h.createUser("Sem lembrete");
    const src = await calendarSource(u);
    const created = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Café",
      date: "2026-08-10",
    });
    expect(created.json.event.remind_days).toBe(null);
  });

  it("a lead time outside what the interface offers is refused by the schema", async () => {
    const u = await h.createUser("Fora");
    const src = await calendarSource(u);
    const bad = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Daqui a um mês",
      date: "2026-09-10",
      remind_days: 30,
    });
    expect(bad.status).toBe(400);
  });
});

// ---
// The cron
// ---
/** Account with email and time zone: the cron needs both to exist. */
async function mailUser(name: string, email: string, timeZone: string): Promise<TestUser> {
  const u = await h.createUser(name);
  await h.db.prepare("UPDATE users SET time_zone = ?1, locale = 'pt' WHERE id = ?2").bind(timeZone, u.id).run();
  await h.db
    .prepare("INSERT INTO auth_identities (id, user_id, provider, provider_uid) VALUES (?1, ?2, 'password', ?3)")
    .bind(`ai-${u.id}`, u.id, email)
    .run();
  return u;
}
const env = () => ({ DB: h.db, APP_ENV: "test" }) as unknown as Env;
const sentRows = (userId: string) =>
  h.db
    .prepare("SELECT event_id, occurrence_date FROM agenda_reminders_sent WHERE user_id = ?1")
    .bind(userId)
    .all<{ event_id: string; occurrence_date: string }>();

describe("reminder · the cron sends once and stays quiet", () => {
  it("sends on the right day and does NOT send again on the next run", async () => {
    const u = await mailUser("Manda", "manda@exemplo.com", "UTC");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Dentista",
      date: "2026-08-10",
      start_time: "14:30",
      end_time: "15:30",
      remind_days: 2,
    });

    // 8h UTC on 2026-08-08 = two days before → due now
    const oito = new Date("2026-08-08T08:00:00Z");
    expect((await runReminders(env(), oito)).sent).toBe(1);
    expect((await sentRows(u.id)).results).toHaveLength(1);
    expect((await sentRows(u.id)).results[0]!.occurrence_date).toBe("2026-08-10");
    expect(
      (await h.db.prepare("SELECT event FROM product_metric_events WHERE user_id = ?1").bind(u.id).all()).results,
    ).toEqual([{ event: "reminder_delivery" }]);

    // running again at the same hour does not repeat (the PK holds)
    expect((await runReminders(env(), oito)).sent).toBe(0);
    // nor an hour later, nor the next day
    expect((await runReminders(env(), new Date("2026-08-08T09:00:00Z"))).sent).toBe(0);
    expect((await runReminders(env(), new Date("2026-08-09T08:00:00Z"))).sent).toBe(0);
    expect((await sentRows(u.id)).results).toHaveLength(1);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) n FROM product_metric_events WHERE user_id = ?1")
        .bind(u.id)
        .first<{ n: number }>())!.n,
    ).toBe(1);
  });

  it("outside 8h local, nobody is woken", async () => {
    const u = await mailUser("Fuso", "fuso@exemplo.com", "Asia/Tokyo");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Reunião",
      date: "2026-08-10",
      remind_days: 0,
    });
    // 8h UTC = 17h in Tokyo: not its hour
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0);
    // 23h UTC on the 9th = 8h on the 10th in Tokyo: now it is
    expect((await runReminders(env(), new Date("2026-08-09T23:00:00Z"))).sent).toBe(1);
  });

  // The CRON-level proof of what the `localNow` test proves at unit level: an account without a reliable time zone
  // receives nothing, at NO hour of the day. Before, these accounts were treated as UTC: whoever was in Brazil got
  // the "good morning" at 5 a.m. The sweep is per hour, so the test runs all 24 to guarantee there is no window
  // where the email slips out.
  it("an account without a time zone gets no reminder at any hour (and the cron says why)", async () => {
    const u = await h.createUser("Sem fuso", { timeZone: null });
    await h.db.prepare("UPDATE users SET locale = 'pt' WHERE id = ?1").bind(u.id).run();
    await h.db
      .prepare("INSERT INTO auth_identities (id, user_id, provider, provider_uid) VALUES (?1, ?2, 'password', ?3)")
      .bind(`ai-${u.id}`, u.id, "semfuso@exemplo.com")
      .run();
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Consulta",
      date: "2026-08-10",
      remind_days: 0,
    });

    for (let hora = 0; hora < 24; hora++) {
      const run = await runReminders(env(), new Date(`2026-08-10T${String(hora).padStart(2, "0")}:00:00Z`));
      expect(run.sent).toBe(0);
      expect(run.skipped.missingZone).toBe(1);
    }
    // and nothing was marked as sent: real silence, not a swallowed email
    expect((await sentRows(u.id)).results).toHaveLength(0);
  });

  it("a corrupted saved time zone is counted separately from a missing one", async () => {
    const u = await mailUser("Torto", "torto@exemplo.com", "Nao/Existe");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Consulta",
      date: "2026-08-10",
      remind_days: 0,
    });
    const run = await runReminders(env(), new Date("2026-08-10T08:00:00Z"));
    expect(run.sent).toBe(0);
    // Falling into `invalidZone` (and not `missingZone`) IS the separation being proven: a saved but corrupted time
    // zone is damaged data, not a registration gap, and deserves its own diagnosis. `missingZone` is not asserted
    // here because the harness is shared within the file: the previous test's account without a time zone stays in
    // the database and keeps entering the sweep.
    expect(run.skipped.invalidZone).toBe(1);
  });

  it("an event WITHOUT a reminder never generates email", async () => {
    const u = await mailUser("Quieto", "quieto@exemplo.com", "UTC");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Sem aviso",
      date: "2026-08-10",
    });
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0);
  });

  it("a recurring series notifies EACH occurrence once, without materializing any row (§7)", async () => {
    const u = await mailUser("Semanal", "semanal@exemplo.com", "UTC");
    const src = await calendarSource(u);
    await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Terapia",
      date: "2026-08-03",
      start_time: "09:00",
      end_time: "10:00",
      remind_days: 0,
      recurrence: { freq: "weekly", interval: 1, byDays: [1] }, // every Monday
    });
    // the calendar still has ONE row, not N
    const linhas = await h.db
      .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1")
      .bind(u.id)
      .first<{ n: number }>();
    expect(linhas!.n).toBe(1);

    expect((await runReminders(env(), new Date("2026-08-03T08:00:00Z"))).sent).toBe(1);
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(1);
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0); // idempotente
    const rows = (await sentRows(u.id)).results.map((r) => r.occurrence_date).sort();
    expect(rows).toEqual(["2026-08-03", "2026-08-10"]);
  });

  it("a canceled occurrence (exception) does not notify", async () => {
    const u = await mailUser("Cancelou", "cancelou@exemplo.com", "UTC");
    const src = await calendarSource(u);
    const ev = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title: "Aula",
      date: "2026-08-03",
      start_time: "09:00",
      end_time: "10:00",
      remind_days: 0,
      recurrence: { freq: "weekly", interval: 1, byDays: [1] },
    });
    const seriesId = ev.json.event.series_id as string;
    const ex = await h.request(u.token, "POST", "/api/agenda/exceptions", {
      series_id: seriesId,
      original_date: "2026-08-10",
      action: "cancel",
    });
    expect(ex.status).toBe(200);
    expect((await runReminders(env(), new Date("2026-08-10T08:00:00Z"))).sent).toBe(0);
  });

  it("§9: one account's cron does not touch another's calendar", async () => {
    const a = await mailUser("Ana", "ana@exemplo.com", "UTC");
    const b = await mailUser("Bruno", "bruno@exemplo.com", "UTC");
    const srcA = await calendarSource(a);
    await h.request(a.token, "POST", "/api/agenda/events", {
      source_id: srcA,
      title: "Só da Ana",
      date: "2026-08-20",
      remind_days: 0,
    });
    expect((await runReminders(env(), new Date("2026-08-20T08:00:00Z"))).sent).toBe(1);
    expect((await sentRows(a.id)).results).toHaveLength(1);
    expect((await sentRows(b.id)).results).toHaveLength(0);
  });
});

describe("reminder · who receives, and what must not silence the run", () => {
  const capture = () => {
    const to: string[] = [];
    const withEmail = {
      DB: h.db,
      APP_ENV: "test",
      EMAIL: {
        send: async (message: { to: string }) => {
          to.push(message.to);
          return { messageId: "m" };
        },
      },
    } as unknown as Env;
    return { to, env: withEmail };
  };
  const remindTomorrow = async (u: TestUser, title: string) => {
    const src = await calendarSource(u);
    const created = await h.request(u.token, "POST", "/api/agenda/events", {
      source_id: src,
      title,
      date: "2026-11-11",
      remind_days: 1,
    });
    expect(created.status).toBe(201);
    return created.json.event.id as string;
  };
  const eight = new Date("2026-11-10T08:00:00Z");

  it("a Google-only account receives at the email Google confirmed, and an account with both identities receives once", async () => {
    const google = await h.createUser("Só Google");
    await h.db.prepare("UPDATE users SET time_zone = 'UTC' WHERE id = ?1").bind(google.id).run();
    await h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, 'google', 'sub-only', 'so.google@exemplo.com')",
      )
      .bind(`g-${google.id}`, google.id)
      .run();
    const both = await mailUser("Duas identidades", "senha@exemplo.com", "UTC");
    await h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, 'google', 'sub-both', 'outro@exemplo.com')",
      )
      .bind(`g-${both.id}`, both.id)
      .run();
    await remindTomorrow(google, "Consulta");
    await remindTomorrow(both, "Reunião");
    const { to, env: withEmail } = capture();
    await runReminders(withEmail, eight);
    expect(to.filter((address) => address === "so.google@exemplo.com")).toHaveLength(1);
    expect(to.filter((address) => address === "senha@exemplo.com" || address === "outro@exemplo.com")).toEqual([
      "senha@exemplo.com",
    ]);
  });

  it("one person's corrupted data does not prevent the others' notice", async () => {
    const broken = await mailUser("Dado ruim", "ruim@exemplo.com", "UTC");
    const fine = await mailUser("Tudo certo", "certo@exemplo.com", "UTC");
    const brokenEvent = await remindTomorrow(broken, "Quebrado");
    await remindTomorrow(fine, "Inteiro");
    await h.db
      .prepare("UPDATE agenda_events SET recurrence_json = '{corrompido' WHERE id = ?1")
      .bind(brokenEvent)
      .run();
    const { to, env: withEmail } = capture();
    const run = await runReminders(withEmail, new Date("2026-11-10T08:00:00Z"));
    expect(to).toContain("certo@exemplo.com");
    expect(run.failed).toBe(1);
  });
});

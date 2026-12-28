// worker/reminders.ts: the cron that sends event reminders by email.
//
// Runs hourly (wrangler.toml · [triggers]) and, for each account, only acts when it IS ~8am IN ITS TIME ZONE. It
// works this way because the Calendar is LOCAL WALL TIME (CONTRACTS §7): "the day of the event" only exists
// relative to `users.time_zone`, and a UTC trigger would send the notice in the morning to some and in the middle
// of the night to others.
//
// What this file does NOT do, on purpose:
//   • does not materialize any occurrence (CONTRACTS §7): expands the series in memory, like the read routes;
//   • does not insist. ONE reminder per (event, occurrence), guaranteed by the PK of agenda_reminders_sent. Running
//     twice in the same hour does not send two emails;
//   • does not announce what has passed: an occurrence before today never becomes a late email.
//
// Encryption: the title is Class C and lives encrypted (docs/ENCRYPTION.md, 'server' regime). The cron can decrypt
// it because the KEK belongs to the Worker: that choice (deliberately not E2E) is what made this reminder possible.
// With E2E, nobody but the person's browser could build the email.

import type { Env } from "./env";
import { exceptionMovedTo, expandSeries, type Recurrence, type RecurrenceException } from "../shared/recurrence";

const parsePayload = (json: string | null): unknown => {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
};
import { dueOccurrences, parseRemindDays, reminderWindow } from "../shared/reminder";
import { getOrCreateDek, decryptField } from "./lib/contentCrypto";
import { sendEmail, reminderEmail } from "./lib/email";
import { recordProductMetric } from "./lib/productMetrics";

/** Local time (in the account's time zone) at which the reminder goes out. In the morning, once. */
const SEND_HOUR = 8;

interface EventRow {
  id: string;
  user_id: string;
  title: string;
  date: string;
  start_time: string | null;
  all_day: number;
  recurrence_json: string | null;
  remind_days: number | null;
  title_enc: string | null;
  enc: number;
}

/**
 * What time it is NOW in an account's time zone, and which day it is there. Uses Intl (available in workerd)
 * instead of offset arithmetic: gets daylight saving for free.
 *
 * Without a reliable time zone, returns `null`, and the caller does NOT send the email. The old default was UTC,
 * and UTC here is not a conservative guess: it is the wrong time disguised as fact. For a Brazilian account, "8am
 * UTC" is 5am. A reminder that arrives in the middle of the night is worse than no reminder, and RFC 5545 §3.3.5
 * says the opposite of what we did: a time without a zone is read in the OBSERVER's zone, not in UTC. Silence >
 * waking someone at the wrong time.
 */
export function localNow(now: Date, timeZone: string | null): { day: string; hour: number } | null {
  if (!timeZone) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(now);
  } catch {
    return null; // stored time zone is garbage: data corruption, not absence. See the log in runReminders
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  // "24" shows up in some implementations for midnight with hour12:false
  const hour = Number(get("hour")) % 24;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour };
}

/**
 * One cron run. Returns how many emails went out, used by the test and the log.
 *
 * `now` is injectable so the test can be deterministic without waiting for 8am.
 */
export async function runReminders(
  env: Env,
  now = new Date(),
): Promise<{ sent: number; failed: number; skipped: { missingZone: number; invalidZone: number } }> {
  // Only accounts that HAVE a reminder configured are considered. The partial index from 0030 makes this scan read
  // only the rows that asked for it, not the calendar of the whole user base. The address does not live in `users`:
  // it comes from the password identity (provider_uid) or, in a Google-only account, from the email Google
  // confirmed. One row per person, even with both identities, so the same notice is never sent twice.
  //
  // A CONFIRMED EMAIL IS MANDATORY HERE, and it is not about server cost: without this clause, anyone could
  // register SOMEONE ELSE's address, never confirm it, create an event with a reminder, and eutimea would start
  // messaging a stranger who never asked for anything, every morning, from our sender domain. That burns sending
  // reputation (the domain becomes spam for everyone) and is communication to a data subject without a legal basis.
  // The cron is the only place in the product that writes outward on its own initiative; it only talks to people
  // who proved they own the inbox.
  const users = (
    await env.DB.prepare(
      `SELECT u.id, u.locale, u.time_zone, COALESCE(
         (SELECT ai.provider_uid FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider = 'password' LIMIT 1),
         (SELECT ai.email FROM auth_identities ai WHERE ai.user_id = u.id AND ai.provider IN ('google', 'apple') AND ai.email IS NOT NULL LIMIT 1)
       ) AS email
       FROM users u
      WHERE u.email_verified_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM agenda_events e WHERE e.user_id = u.id AND e.remind_days IS NOT NULL)`,
    ).all<{ id: string; email: string | null; locale: string | null; time_zone: string | null }>()
  ).results;

  let sent = 0;
  // Accounts skipped for lack of a reliable time zone. The count is AGGREGATE and carries nobody's id: it answers
  // "why did no email go out today?" without becoming a user trail (Level A). Absent and invalid are counted
  // separately on purpose: the second is corrupted data, not a gap.
  let missingZone = 0;
  let invalidZone = 0;
  // An account with bad data (corrupted recurrence, encryption unavailable) must not silence the others. The
  // failure is counted without an id, like the skips above.
  let failed = 0;
  for (const user of users) {
    try {
      sent += await remindUser(
        env,
        now,
        user,
        () => missingZone++,
        () => invalidZone++,
      );
    } catch {
      failed++;
    }
  }
  if (failed) console.error("reminders_user_failed", { failed });

  if (missingZone || invalidZone) {
    // `console` is what the cron has: the return value is discarded by the caller (worker/index.ts).
    console.warn("reminders_skipped_no_time_zone", { missingZone, invalidZone });
  }
  return { sent, failed, skipped: { missingZone, invalidZone } };
}

/** ONE person's reminders in this run. Returns how many emails went out. */
async function remindUser(
  env: Env,
  now: Date,
  user: { id: string; email: string | null; locale: string | null; time_zone: string | null },
  onMissingZone: () => void,
  onInvalidZone: () => void,
): Promise<number> {
  let sent = 0;
  if (!user.email) return 0; // account without an address has nowhere to send
  const local = localNow(now, user.time_zone);
  if (!local) {
    // Without a reliable time zone there is no "their 8am", and inventing one is the bug this fix kills.
    if (user.time_zone) onInvalidZone();
    else onMissingZone();
    return 0;
  }
  const { day: today, hour } = local;
  if (hour !== SEND_HOUR) return 0; // not THEIR time yet

  const { from, to } = reminderWindow(today);

  // CONTRACTS §9: every query is scoped by user_id, including here inside the cron.
  const events = (
    await env.DB.prepare("SELECT * FROM agenda_events WHERE user_id = ?1 AND remind_days IS NOT NULL")
      .bind(user.id)
      .all<EventRow>()
  ).results;
  if (events.length === 0) return 0;

  const exceptions = (
    await env.DB.prepare(
      `SELECT series_id, original_date, action, payload_json FROM agenda_exceptions
      WHERE user_id = ?1 AND original_date BETWEEN ?2 AND ?3`,
    )
      .bind(user.id, from, to)
      .all<{ series_id: string; original_date: string; action: string; payload_json: string | null }>()
  ).results;

  // already notified in this window: a single read instead of one SELECT per occurrence
  const already = new Set(
    (
      await env.DB.prepare(
        `SELECT event_id, occurrence_date FROM agenda_reminders_sent
        WHERE user_id = ?1 AND occurrence_date BETWEEN ?2 AND ?3`,
      )
        .bind(user.id, from, to)
        .all<{ event_id: string; occurrence_date: string }>()
    ).results.map((r) => `${r.event_id}|${r.occurrence_date}`),
  );

  let dek: CryptoKey | null = null;
  for (const ev of events) {
    const remindDays = parseRemindDays(ev.remind_days);
    if (remindDays === null) continue;

    const rule = ev.recurrence_json ? (JSON.parse(ev.recurrence_json) as Recurrence) : null;
    const evExceptions: RecurrenceException[] = exceptions
      .filter((x) => x.series_id === ev.id)
      .map((x) => ({
        original_date: x.original_date,
        action: x.action === "modify" ? "modify" : "cancel",
        moved_to: x.action === "modify" ? exceptionMovedTo(parsePayload(x.payload_json)) : null,
      }));
    const occurrences = expandSeries(ev.date, rule, from, to, evExceptions).map((o) => o.date);
    const due = dueOccurrences(today, { occurrences, remindDays }).filter((occ) => !already.has(`${ev.id}|${occ}`));
    if (due.length === 0) continue;

    // the DEK is only requested when there is an email to send (per-isolate cache in contentCrypto.ts)
    if (dek === null) dek = await getOrCreateDek(env.DB, env, user.id);
    let title = ev.title;
    if (ev.enc === 1 && ev.title_enc && dek) {
      title = await decryptField(ev.title_enc, dek, "agenda_events", ev.id, "title");
    }

    for (const occ of due) {
      // MARK BEFORE SENDING. If the email fails, the person misses that day's notice. The opposite (send, fail to
      // record, and the next cron sends again) is an app that repeats the same notice, which is exactly what we do
      // not want to be. Silence > insistence.
      const claim = await env.DB.prepare(
        `INSERT OR IGNORE INTO agenda_reminders_sent (event_id, user_id, occurrence_date)
         VALUES (?1, ?2, ?3)`,
      )
        .bind(ev.id, user.id, occ)
        .run();
      if (!claim.meta.changes) continue; // another run got it first

      const mail = reminderEmail(
        { title, date: occ, time: ev.all_day === 1 ? null : ev.start_time, daysAhead: remindDays },
        user.locale,
      );
      await sendEmail(env, { to: user.email, subject: mail.subject, text: mail.text });
      await recordProductMetric(env.DB, user.id, "reminder_delivery", `${ev.id}:${occ}`).catch(() => {});
      sent++;
    }
  }
  return sent;
}

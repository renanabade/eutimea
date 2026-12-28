// worker/lib/calendarSubscriptions.ts: calendar subscribed by iCal link (#75).
//
// The subscription is an ordinary calendar (`sources.type='calendar'`) with a row in `calendar_subscriptions`.
// While it exists, the source is read-only (sourceAccess.subscribed) and only this module writes to its events:
// each fetch mirrors the feed, rewriting only what changed (hash per event, keyed by UID) and deleting what
// disappeared from the origin.
//
// The link is secret: it is stored encrypted with CALENDAR_LINK_KEK and never leaves in a response, log or error.
// The interface only sees `url_label` (host and end of the address).

import type { Env } from "../env";
import { LIMITS } from "../../shared/limits";
import { parseIcs, type ParsedIcsEvent } from "../../shared/ics";
import { normalizeCalendarLink } from "../../shared/calendarLink";
import { isValidTimeZone } from "../../shared/region";
import { addIsoDays } from "../../shared/eventTime";
import { fetchCalendarLink, type CalendarFetchError } from "./calendarFetch";
import { openSecret, sealSecret } from "./secretEnvelope";
import { encryptField, getOrCreateDek } from "./contentCrypto";
import { createSourceCommand } from "../sources/commands";
import { hasPlan } from "./entitlements";

const MIN_REFRESH_MINUTES = 60;
const MAX_REFRESH_MINUTES = 1440;
const LEASE_MS = 120_000;
const BATCH_PER_RUN = 10;

export function calendarSubscriptionsConfigured(env: Env): env is Env & { CALENDAR_LINK_KEK: string } {
  return !!env.CALENDAR_LINK_KEK;
}

export type SubscriptionError =
  CalendarFetchError | "not_configured" | "subscription_limit" | "limit_reached" | "time_zone_unknown";

export interface SubscriptionStatus {
  source_id: string;
  url_label: string;
  last_success_at: string | null;
  last_fetched_at: string | null;
  last_error: string | null;
  unsupported_count: number;
  truncated: boolean;
  refresh_minutes: number;
}

/** What the interface may show of the link: the host and the last 4 characters. */
export function linkLabel(url: string): string {
  const parsed = new URL(url);
  const tail = `${parsed.pathname}${parsed.search}`.replace(/\/+$/, "");
  return tail.length > 4 ? `${parsed.hostname}/…${tail.slice(-4)}` : parsed.hostname;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function clampRefresh(minutes: number | null): number {
  return Math.min(MAX_REFRESH_MINUTES, Math.max(MIN_REFRESH_MINUTES, minutes ?? MIN_REFRESH_MINUTES));
}

function minutesFromNow(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

export async function subscriptionLimit(env: Env, userId: string): Promise<{ limit: number; premium: boolean }> {
  const premium = await hasPlan(env.DB, userId);
  return { limit: premium ? LIMITS.calendarSubscriptionsPremium : LIMITS.calendarSubscriptionsFree, premium };
}

type EventRow = { id: string; payload_json: string | null };
type Mirror = { written: number; removed: number; unsupported: number; truncated: boolean };

/** Outside the mirror window (1 year back to 2 years ahead), counting series that continue. */
function outsideWindow(event: ParsedIcsEvent, today: string): boolean {
  if (event.date > addIsoDays(today, 730)) return true;
  if (event.date >= addIsoDays(today, -365)) return false;
  if (!event.recurrence) return true;
  const until = (event.recurrence as { until?: string | null }).until;
  return !!until && until < addIsoDays(today, -365);
}

/**
 * Mirrors the feed into the source: rewrites what changed, creates the new, deletes what disappeared from the
 * origin.
 */
export async function mirrorFeed(
  env: Env,
  userId: string,
  sourceId: string,
  content: string,
  timeZone: string,
): Promise<Mirror> {
  const dek = await getOrCreateDek(env.DB, env, userId);
  const parsed = parseIcs(content, timeZone);
  const today = new Date().toISOString().slice(0, 10);
  const seen = new Set<string>();
  const wanted: Array<{ event: ParsedIcsEvent; hash: string }> = [];
  let unsupported = 0;
  for (const event of parsed.events) {
    if (event.cancelled || seen.has(event.uid)) continue;
    seen.add(event.uid);
    if (event.issues.includes("invalid_start") || outsideWindow(event, today)) {
      if (event.issues.includes("invalid_start")) unsupported++;
      continue;
    }
    // A repeat rule the product cannot represent yet: the 1st occurrence is kept, and counted.
    if (event.issues.includes("unsupported_recurrence") || event.issues.includes("multi_day")) unsupported++;
    const normalized = { ...event, remind_days: null };
    const hash = await sha256(
      JSON.stringify([
        normalized.title,
        normalized.location,
        normalized.date,
        normalized.start_time,
        normalized.end_time,
        normalized.all_day,
        normalized.recurrence,
        normalized.exclusions,
        normalized.modifications,
      ]),
    );
    wanted.push({ event: normalized, hash });
  }
  const truncated = wanted.length > LIMITS.subscriptionEvents;
  const kept = wanted.slice(0, LIMITS.subscriptionEvents);

  const existing = await env.DB.prepare(
    "SELECT id, payload_json FROM agenda_events WHERE user_id = ?1 AND source_id = ?2",
  )
    .bind(userId, sourceId)
    .all<EventRow>();
  const byUid = new Map<string, { id: string; hash: string | null }>();
  const orphans: string[] = [];
  for (const row of existing.results) {
    let payload: { ics_uid?: string; ics_hash?: string } = {};
    try {
      payload = JSON.parse(row.payload_json ?? "{}");
    } catch {
      /* a row without a readable payload is removed by the mirror */
    }
    if (payload.ics_uid && !byUid.has(payload.ics_uid))
      byUid.set(payload.ics_uid, { id: row.id, hash: payload.ics_hash ?? null });
    else orphans.push(row.id);
  }

  // Changed at the origin: the row is removed and comes back with the SAME id (the encryption binds the id).
  // Everything goes in batches via json_each: a 2000-event feed cannot turn into thousands of statements, because
  // D1 has a query cap per invocation.
  const replaced: string[] = [];
  const eventRows: Record<string, unknown>[] = [];
  const exceptionRows: Record<string, unknown>[] = [];
  for (const { event, hash } of kept) {
    const current = byUid.get(event.uid);
    byUid.delete(event.uid);
    if (current?.hash === hash) continue;
    if (current) replaced.push(current.id);
    const id = current?.id ?? crypto.randomUUID();
    const titleText = event.title || "—";
    eventRows.push({
      id,
      title: dek ? "" : titleText,
      date: event.date,
      start_time: event.start_time,
      end_time: event.end_time,
      all_day: event.all_day ? 1 : 0,
      recurrence_json: event.recurrence ? JSON.stringify(event.recurrence) : null,
      payload_json: JSON.stringify({ ics_uid: event.uid, ics_hash: hash }),
      title_enc: dek ? await encryptField(titleText, dek, "agenda_events", id, "title") : null,
      location: dek ? (event.location ? "" : null) : event.location,
      location_enc:
        dek && event.location ? await encryptField(event.location, dek, "agenda_events", id, "location") : null,
      enc: dek ? 1 : 0,
      time_zone: event.all_day || !event.start_time ? null : timeZone,
    });
    for (const originalDate of event.exclusions) {
      exceptionRows.push({
        id: crypto.randomUUID(),
        series_id: id,
        original_date: originalDate,
        action: "cancel",
        payload_json: "{}",
        title_enc: null,
        location_enc: null,
        enc: 0,
      });
    }
    for (const modification of event.modifications) {
      const exceptionId = crypto.randomUUID();
      const payload: Record<string, unknown> = {
        start_time: modification.start_time,
        end_time: modification.end_time,
        all_day: modification.all_day,
        ...(modification.date ? { date: modification.date } : {}),
        ...(dek ? {} : { title: modification.title, location: modification.location }),
      };
      exceptionRows.push({
        id: exceptionId,
        series_id: id,
        original_date: modification.original_date,
        action: "modify",
        payload_json: JSON.stringify(payload),
        title_enc: dek ? await encryptField(modification.title, dek, "agenda_exceptions", exceptionId, "title") : null,
        location_enc:
          dek && modification.location
            ? await encryptField(modification.location, dek, "agenda_exceptions", exceptionId, "location")
            : null,
        enc: dek ? 1 : 0,
      });
    }
  }
  const gone = [...[...byUid.values()].map((row) => row.id), ...orphans];
  const chunks = <T>(rows: T[], size = 250) =>
    Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
  const statements: D1PreparedStatement[] = [];
  for (const ids of chunks([...replaced, ...gone])) {
    statements.push(
      env.DB.prepare(
        "DELETE FROM agenda_exceptions WHERE user_id = ?1 AND series_id IN (SELECT value FROM json_each(?2))",
      ).bind(userId, JSON.stringify(ids)),
    );
    statements.push(
      env.DB.prepare(
        "DELETE FROM agenda_events WHERE user_id = ?1 AND source_id = ?2 AND id IN (SELECT value FROM json_each(?3))",
      ).bind(userId, sourceId, JSON.stringify(ids)),
    );
  }
  const field = (name: string) => `json_extract(value, '$.${name}')`;
  for (const rows of chunks(eventRows)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO agenda_events
         (id, user_id, source_id, series_id, title, date, start_time, end_time, all_day, tone,
          recurrence_json, payload_json, title_enc, location, location_enc, enc, remind_days, time_zone)
       SELECT ${field("id")}, ?1, ?2, ${field("id")}, ${field("title")}, ${field("date")}, ${field("start_time")}, ${field("end_time")},
              ${field("all_day")}, NULL, ${field("recurrence_json")}, ${field("payload_json")}, ${field("title_enc")}, ${field("location")},
              ${field("location_enc")}, ${field("enc")}, NULL, ${field("time_zone")}
       FROM json_each(?3)`,
      ).bind(userId, sourceId, JSON.stringify(rows)),
    );
  }
  for (const rows of chunks(exceptionRows)) {
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO agenda_exceptions (id, user_id, series_id, original_date, action, payload_json, title_enc, location_enc, enc)
       SELECT ${field("id")}, ?1, ${field("series_id")}, ${field("original_date")}, ${field("action")}, ${field("payload_json")},
              ${field("title_enc")}, ${field("location_enc")}, ${field("enc")}
       FROM json_each(?2)`,
      ).bind(userId, JSON.stringify(rows)),
    );
  }
  if (statements.length) await env.DB.batch(statements);
  const written = eventRows.length;
  return { written, removed: gone.length, unsupported, truncated };
}

async function accountZone(env: Env, userId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  return row?.time_zone && isValidTimeZone(row.time_zone) ? row.time_zone : null;
}

export async function createSubscription(
  env: Env,
  userId: string,
  input: { url: string; title?: string; color?: string | null },
): Promise<
  | { ok: true; source_id: string; title: string }
  | { ok: false; error: SubscriptionError; status: 400 | 402 | 409 | 422 | 502 | 503; limit?: number }
> {
  if (!calendarSubscriptionsConfigured(env)) return { ok: false, error: "not_configured", status: 503 };
  const link = normalizeCalendarLink(input.url);
  if (!link.ok) return { ok: false, error: `link_${link.error}`, status: 400 };
  const { limit, premium } = await subscriptionLimit(env, userId);
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM calendar_subscriptions WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= limit) {
    return premium
      ? { ok: false, error: "limit_reached", status: 422, limit }
      : { ok: false, error: "subscription_limit", status: 402, limit };
  }
  const timeZone = await accountZone(env, userId);
  if (!timeZone) return { ok: false, error: "time_zone_unknown", status: 409 };
  const fetched = await fetchCalendarLink(env, link.url);
  if (!fetched.ok) return { ok: false, error: fetched.error, status: fetched.status };
  if ("notModified" in fetched) return { ok: false, error: "link_unreachable", status: 502 };

  const feedName = parseIcs(fetched.content.slice(0, 16384), "UTC").name?.trim();
  const title = (input.title?.trim() || feedName || new URL(link.url).hostname).slice(0, 120);
  const created = await createSourceCommand(env, userId, { type: "calendar", title, color: input.color ?? null });
  if (!created.ok) return { ok: false, error: "limit_reached", status: 422 };
  const sourceId = created.sourceId;
  const refresh = clampRefresh(fetched.refreshMinutes);
  await env.DB.prepare(
    `INSERT INTO calendar_subscriptions (source_id, user_id, url_enc, url_label, etag, last_modified, refresh_minutes, last_fetched_at, next_attempt_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  )
    .bind(
      sourceId,
      userId,
      await sealSecret(link.url, env.CALENDAR_LINK_KEK),
      linkLabel(link.url),
      fetched.etag,
      fetched.lastModified,
      refresh,
      new Date().toISOString(),
      minutesFromNow(refresh),
    )
    .run();
  const mirror = await mirrorFeed(env, userId, sourceId, fetched.content, timeZone);
  await env.DB.prepare(
    `UPDATE calendar_subscriptions SET content_hash=?2, last_success_at=?3, unsupported_count=?4, truncated=?5 WHERE source_id=?1`,
  )
    .bind(
      sourceId,
      await sha256(fetched.content),
      new Date().toISOString(),
      mirror.unsupported,
      mirror.truncated ? 1 : 0,
    )
    .run();
  return { ok: true, source_id: sourceId, title };
}

type SubscriptionRow = {
  source_id: string;
  user_id: string;
  url_enc: string;
  etag: string | null;
  last_modified: string | null;
  content_hash: string | null;
  failure_count: number;
  refresh_minutes: number;
};

/**
 * Fetches and mirrors a subscription. `force` is "Refresh now": it ignores the scheduled time and the conditional
 * header, but not the lease (two fetches of the same source never run together).
 */
export async function refreshSubscription(
  env: Env,
  sourceId: string,
  options: { force?: boolean } = {},
): Promise<{ ok: true; changed: boolean } | { ok: false; error: string }> {
  if (!calendarSubscriptionsConfigured(env)) return { ok: false, error: "not_configured" };
  const lease = crypto.randomUUID();
  const now = new Date().toISOString();
  const claimed = await env.DB.prepare(
    `UPDATE calendar_subscriptions SET lease_token=?2, lease_until=?3
     WHERE source_id=?1 AND (lease_until IS NULL OR lease_until < ?4) AND (?5 = 1 OR next_attempt_at <= ?4)`,
  )
    .bind(sourceId, lease, new Date(Date.now() + LEASE_MS).toISOString(), now, options.force ? 1 : 0)
    .run();
  if (!(claimed.meta.changes > 0)) return { ok: false, error: "busy" };
  const row = await env.DB.prepare("SELECT * FROM calendar_subscriptions WHERE source_id=?1")
    .bind(sourceId)
    .first<SubscriptionRow>();
  if (!row) return { ok: false, error: "not_found" };
  const finish = (sql: string, ...values: unknown[]) =>
    env.DB.prepare(
      `UPDATE calendar_subscriptions SET ${sql}, last_fetched_at=?2, lease_token=NULL, lease_until=NULL WHERE source_id=?1 AND lease_token=?3`,
    )
      .bind(sourceId, new Date().toISOString(), lease, ...values)
      .run();
  const fail = async (error: string) => {
    // Same idea as Google: spaces out attempts on failure, without exceeding one day.
    const backoff = Math.min(MAX_REFRESH_MINUTES, row.refresh_minutes * 2 ** Math.min(row.failure_count, 5));
    await finish("last_error=?4, failure_count=failure_count+1, next_attempt_at=?5", error, minutesFromNow(backoff));
    return { ok: false as const, error };
  };
  try {
    const timeZone = await accountZone(env, row.user_id);
    if (!timeZone) return await fail("time_zone_unknown");
    const url = await openSecret(row.url_enc, env.CALENDAR_LINK_KEK);
    const fetched = await fetchCalendarLink(
      env,
      url,
      options.force ? {} : { etag: row.etag, lastModified: row.last_modified },
    );
    if (!fetched.ok) return await fail(fetched.error);
    if ("notModified" in fetched) {
      await finish(
        "last_error=NULL, failure_count=0, last_success_at=?4, next_attempt_at=?5",
        new Date().toISOString(),
        minutesFromNow(row.refresh_minutes),
      );
      return { ok: true, changed: false };
    }
    const refresh = clampRefresh(fetched.refreshMinutes);
    const contentHash = await sha256(fetched.content);
    const unchanged = contentHash === row.content_hash;
    const mirror = unchanged ? null : await mirrorFeed(env, row.user_id, sourceId, fetched.content, timeZone);
    await finish(
      `last_error=NULL, failure_count=0, last_success_at=?4, next_attempt_at=?5, refresh_minutes=?6, etag=?7, last_modified=?8, content_hash=?9
       ${mirror ? ", unsupported_count=?10, truncated=?11" : ""}`,
      new Date().toISOString(),
      minutesFromNow(refresh),
      refresh,
      fetched.etag,
      fetched.lastModified,
      contentHash,
      ...(mirror ? [mirror.unsupported, mirror.truncated ? 1 : 0] : []),
    );
    return { ok: true, changed: !!mirror && mirror.written + mirror.removed > 0 };
  } catch (error) {
    // The internal error does not carry the link: only the error name goes to the log and the status.
    console.error("calendar_subscription_failed", error instanceof Error ? error.name : "unknown");
    return await fail("link_unreachable");
  }
}

/** Cron every 10 minutes: the due subscriptions, in a small batch per run. */
export async function runDueSubscriptions(env: Env): Promise<void> {
  if (!calendarSubscriptionsConfigured(env)) return;
  const due = await env.DB.prepare(
    `SELECT source_id FROM calendar_subscriptions
     WHERE next_attempt_at <= ?1 AND (lease_until IS NULL OR lease_until < ?1)
     ORDER BY next_attempt_at LIMIT ?2`,
  )
    .bind(new Date().toISOString(), BATCH_PER_RUN)
    .all<{ source_id: string }>();
  for (const { source_id } of due.results) {
    try {
      await refreshSubscription(env, source_id);
    } catch (error) {
      console.error("calendar_subscription_cron_failed", error instanceof Error ? error.name : "unknown");
    }
  }
}

export async function listSubscriptions(
  env: Env,
  userId: string,
): Promise<{ subscriptions: SubscriptionStatus[]; limit: number; premium: boolean; configured: boolean }> {
  const rows = await env.DB.prepare(
    `SELECT source_id, url_label, last_success_at, last_fetched_at, last_error, unsupported_count, truncated, refresh_minutes
     FROM calendar_subscriptions WHERE user_id = ?1 ORDER BY created_at`,
  )
    .bind(userId)
    .all<Omit<SubscriptionStatus, "truncated"> & { truncated: number }>();
  const { limit, premium } = await subscriptionLimit(env, userId);
  return {
    subscriptions: rows.results.map((row) => ({ ...row, truncated: row.truncated === 1 })),
    limit,
    premium,
    configured: calendarSubscriptionsConfigured(env),
  };
}

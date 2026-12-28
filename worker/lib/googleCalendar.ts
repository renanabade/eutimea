import { OWN_EVENTS } from "./agendaEvents";
import type { Env } from "../env";
import type { AgendaEvent } from "../../shared/types";
import { formatRrule, parseRrule, type Recurrence } from "../../shared/recurrence";
import { LIMITS } from "../../shared/limits";
import { isValidTimeZone } from "../../shared/region";
import { crossesMidnight, endDateOf } from "../../shared/eventTime";
import { getOrCreateDek, encryptField } from "./contentCrypto";
import { openSecret, sealSecret } from "./secretEnvelope";
import { toEvent, type EventRow } from "./agendaEvents";

export interface GoogleConnectionRow {
  user_id: string;
  source_id: string;
  google_email: string;
  calendar_id: string;
  refresh_token_enc: string;
  sync_token: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  last_attempted_at: string | null;
  sync_lock_token: string | null;
  sync_lock_until: string | null;
  sync_generation: number;
  connection_generation: number;
  failure_count: number;
  next_attempt_at: string | null;
}

export interface GoogleSyncResult {
  pulled: number;
  pushed: number;
  busy?: true;
  deferred?: true;
}

interface GoogleEvent {
  id: string;
  etag?: string;
  status?: string;
  updated?: string;
  summary?: string;
  location?: string;
  recurringEventId?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  recurrence?: string[];
  reminders?: { useDefault?: boolean; overrides?: Array<{ method?: string; minutes?: number }> };
  extendedProperties?: { private?: Record<string, string> };
}

interface LinkRow {
  user_id: string;
  source_id: string;
  agenda_event_id: string | null;
  google_event_id: string;
  google_etag: string | null;
  local_synced_at: string | null;
  google_updated_at: string | null;
  local_deleted_at: string | null;
}

const GOOGLE_SCOPE = "openid email profile https://www.googleapis.com/auth/calendar.events.owned";

export function googleCalendarConfigured(env: Env): boolean {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_TOKEN_KEK);
}

function redirectUri(env: Env): string {
  return `${env.APP_URL ?? "http://localhost:8787"}/api/google-calendar/callback`;
}

export function googleAuthorizationUrl(env: Env, state: string): string {
  const query = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(env),
    response_type: "code",
    scope: GOOGLE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
}

export async function exchangeGoogleCode(
  env: Env,
  code: string,
): Promise<{ refreshToken: string; idToken: string | null } | null> {
  if (!googleCalendarConfigured(env)) return null;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: redirectUri(env),
      grant_type: "authorization_code",
    }),
  });
  if (!response.ok) return null;
  const token = (await response.json()) as { refresh_token?: string; id_token?: string };
  return token.refresh_token ? { refreshToken: token.refresh_token, idToken: token.id_token ?? null } : null;
}

async function accessToken(env: Env, connection: GoogleConnectionRow): Promise<string> {
  if (!googleCalendarConfigured(env)) throw new Error("google_not_configured");
  const refreshToken = await openSecret(connection.refresh_token_enc, env.GOOGLE_TOKEN_KEK!);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      grant_type: "refresh_token",
    }),
  });
  const body = (await response.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!response.ok) {
    if (body.error === "invalid_grant") throw new Error("google_auth_invalid_grant");
    throw new Error(`google_refresh_${response.status}`);
  }
  if (!body.access_token) throw new Error("google_refresh_missing_token");
  return body.access_token;
}

async function googleRequest<T>(
  token: string,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; data: T | null }> {
  const response = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = response.status === 204 ? null : ((await response.json().catch(() => null)) as T | null);
  return { status: response.status, data };
}

function addDays(iso: string, amount: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function timedEnd(date: string, time: string): string {
  const value = new Date(`${date}T${time}:00Z`);
  value.setUTCMinutes(value.getUTCMinutes() + 60);
  return value.toISOString().slice(0, 19);
}

function recurrenceToGoogle(rule: Recurrence | null): string[] | undefined {
  if (!rule) return undefined;
  return [`RRULE:${formatRrule(rule, "T235959Z")}`];
}

// The BYDAY ordinal ("2TU", "-1FR") is part of the rule: discarding it turned "2nd Tuesday of the month" into
// "every Tuesday". The reader is the same as for .ics; a rule that does not fit gets no recurrence.
function recurrenceFromGoogle(lines: string[] | undefined): Recurrence | null {
  const line = lines?.find((item) => item.startsWith("RRULE:"));
  if (!line) return null;
  const { rule } = parseRrule(line.slice(6));
  if (rule?.count) rule.count = Math.min(rule.count, 1000);
  return rule;
}

function localDateTime(value: string | undefined, timeZone: string): { date: string; time: string | null } | null {
  if (!value) return null;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return { date: value.slice(0, 10), time: value.slice(11, 16) || null };
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

function googleShape(event: AgendaEvent, timeZone: string) {
  const allDay = event.all_day || !event.start_time;
  const eventTimeZone = event.time_zone || timeZone;
  const start = allDay
    ? { date: event.date }
    : { dateTime: `${event.date}T${event.start_time}:00`, timeZone: eventTimeZone };
  const end = allDay
    ? { date: addDays(event.date, 1) }
    : {
        // the END date, which is the next one when the event crosses midnight: sending `event.date` here would
        // publish to Google an event that ends before it starts
        dateTime: event.end_time
          ? `${endDateOf(event.date, event.start_time, event.end_time)}T${event.end_time}:00`
          : timedEnd(event.date, event.start_time!),
        timeZone: eventTimeZone,
      };
  return {
    summary: event.title,
    location: event.location ?? undefined,
    start,
    end,
    recurrence: recurrenceToGoogle(event.recurrence as Recurrence | null) ?? [],
    reminders:
      event.remind_days == null
        ? { useDefault: true }
        : { useDefault: false, overrides: [{ method: "popup", minutes: event.remind_days * 1440 }] },
    extendedProperties: {
      private: {
        eutimea_event_id: event.id,
        eutimea_kind: event.event_kind === "birthday" ? "birthday" : "event",
        ...(event.birth_year ? { eutimea_birth_year: String(event.birth_year) } : {}),
      },
    },
  };
}

/** ID supplied by us makes the insert idempotent after a timeout or failure between Google and D1. */
function googleEventId(eventId: string): string {
  return `eut${eventId.toLowerCase().replace(/[^0-9a-v]/g, "")}`;
}

function googleApiError(operation: string, status: number, data: unknown): Error {
  if (status === 401) return new Error("google_auth_unauthorized");
  const reason = (data as { error?: { errors?: Array<{ reason?: string }> } } | null)?.error?.errors?.[0]?.reason;
  if (status === 403 && reason === "insufficientPermissions") {
    return new Error("google_auth_insufficient_permissions");
  }
  return new Error(`google_${operation}_${status}${reason ? `_${reason}` : ""}`.slice(0, 120));
}

function localShape(event: GoogleEvent, timeZone: string) {
  const allDay = !!event.start?.date;
  const start = allDay ? { date: event.start!.date!, time: null } : localDateTime(event.start?.dateTime, timeZone);
  if (!start) return null;
  const end = allDay ? null : localDateTime(event.end?.dateTime, timeZone);
  const privateFields = event.extendedProperties?.private ?? {};
  return {
    title: (event.summary ?? "").trim() || "(sem título)",
    location: (event.location ?? "").trim() || null,
    date: start.date,
    start_time: start.time,
    // An end on the next day with a time EARLIER than the start is an event crossing midnight, and it now fits the
    // model (shared/eventTime.ts). Previously the end time was thrown away here: a 23:00→00:30 meeting coming from
    // Google silently became a 23:00 event with no end at all. What still becomes null is what really does not fit:
    // more than ~24h.
    end_time:
      end && (end.date === start.date || (end.date === addDays(start.date, 1) && crossesMidnight(start.time, end.time)))
        ? end.time
        : null,
    all_day: allDay,
    recurrence: recurrenceFromGoogle(event.recurrence),
    remind_days: null,
    event_kind: privateFields.eutimea_kind === "birthday" ? "birthday" : "event",
    birth_year: /^\d{4}$/.test(privateFields.eutimea_birth_year ?? "")
      ? Number(privateFields.eutimea_birth_year)
      : null,
  } as const;
}

async function listGoogleEvents(
  token: string,
  connection: GoogleConnectionRow,
): Promise<{ events: GoogleEvent[]; nextSyncToken: string | null }> {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(connection.calendar_id)}/events`;
  const collect = async (useSyncToken: boolean) => {
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | null = null;
    do {
      const query = new URLSearchParams({ maxResults: "2500", showDeleted: "true", singleEvents: "false" });
      if (useSyncToken && connection.sync_token) query.set("syncToken", connection.sync_token);
      else {
        const now = new Date();
        query.set(
          "timeMin",
          new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate())).toISOString(),
        );
        query.set(
          "timeMax",
          new Date(Date.UTC(now.getUTCFullYear() + 2, now.getUTCMonth(), now.getUTCDate())).toISOString(),
        );
      }
      if (pageToken) query.set("pageToken", pageToken);
      const response = await googleRequest<{ items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string }>(
        token,
        `${base}?${query}`,
      );
      if (response.status === 410 && useSyncToken) return null;
      if (response.status >= 400 || !response.data) throw googleApiError("list", response.status, response.data);
      events.push(...(response.data.items ?? []));
      pageToken = response.data.nextPageToken;
      nextSyncToken = response.data.nextSyncToken ?? nextSyncToken;
    } while (pageToken);
    return { events, nextSyncToken };
  };
  return (await collect(!!connection.sync_token)) ?? (await collect(false))!;
}

async function createGoogleEvent(
  token: string,
  connection: GoogleConnectionRow,
  event: AgendaEvent,
  timeZone: string,
): Promise<GoogleEvent> {
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(connection.calendar_id)}/events`;
  const id = googleEventId(event.id);
  const response = await googleRequest<GoogleEvent>(token, url, {
    method: "POST",
    body: JSON.stringify({ id, ...googleShape(event, timeZone) }),
  });
  if (response.status === 409) {
    const existing = await googleRequest<GoogleEvent>(token, `${url}/${encodeURIComponent(id)}`);
    if (existing.status < 400 && existing.data?.id) return existing.data;
    throw googleApiError("get", existing.status, existing.data);
  }
  if (response.status >= 400 || !response.data?.id) throw googleApiError("create", response.status, response.data);
  return response.data;
}

async function patchGoogleEvent(
  token: string,
  connection: GoogleConnectionRow,
  googleId: string,
  event: AgendaEvent,
  timeZone: string,
): Promise<GoogleEvent> {
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(connection.calendar_id)}/events/${encodeURIComponent(googleId)}`;
  const response = await googleRequest<GoogleEvent>(token, url, {
    method: "PATCH",
    body: JSON.stringify(googleShape(event, timeZone)),
  });
  if (response.status >= 400 || !response.data?.id) throw googleApiError("patch", response.status, response.data);
  return response.data;
}

async function deleteGoogleEvent(token: string, connection: GoogleConnectionRow, googleId: string): Promise<void> {
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(connection.calendar_id)}/events/${encodeURIComponent(googleId)}`;
  const response = await googleRequest<unknown>(token, url, { method: "DELETE" });
  if (response.status >= 400 && response.status !== 404 && response.status !== 410)
    throw googleApiError("delete", response.status, response.data);
}

/**
 * Instant of a timestamp from our database OR from Google, in UTC ms (NaN when unreadable).
 *
 *  There are TWO formats coexisting in the same column: SQLite writes `datetime('now')` as "2026-08-11 22:47:24"
 *  (space, no time zone, but it is UTC) and the routes that update write ISO with Z ("2026-08-12T00:00:00.000Z").
 *  `Date.parse` reads the first as LOCAL time, so in a negative time zone it "happens" hours later than it really
 *  did, and a recent edit looked OLDER than the last sync. The effect was silence: the change simply never went up
 *  to Google, with no error at all. Normalizing here fixes the whole comparison at once.
 */
function instante(valor: string | null | undefined): number {
  if (!valor) return Number.NaN;
  const texto = valor.trim();
  // already has a declared time zone (Z or ±hh:mm)? trust it. Otherwise it is our timestamp: UTC.
  const temFuso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(texto);
  return Date.parse(temFuso ? texto : `${texto.replace(" ", "T")}Z`);
}

function newer(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = instante(left);
  const b = instante(right);
  return Number.isFinite(a) && Number.isFinite(b) ? a > b : Date.parse(left ?? "") > Date.parse(right ?? "");
}

/** Errors that only a new Google authorization can resolve. */
export function googleCalendarNeedsReconnect(error: string | null | undefined): boolean {
  if (!error) return false;
  return (
    error === "google_auth_invalid_grant" ||
    error === "google_auth_unauthorized" ||
    error === "google_auth_insufficient_permissions"
  );
}

/**
 * Per-account lease: cron, tab focus and a local write may request a sync together. Without this lock, two runs see
 * the same event still unlinked and publish two copies to Google.
 */
async function requestSync(env: Env, userId: string): Promise<{ connection_generation: number } | null> {
  return env.DB.prepare(
    `UPDATE google_calendar_connections
     SET sync_generation = sync_generation + 1
     WHERE user_id = ?1
     RETURNING connection_generation`,
  )
    .bind(userId)
    .first<{ connection_generation: number }>();
}

async function acquireSyncLease(
  env: Env,
  userId: string,
  connectionGeneration: number,
): Promise<{ connection: GoogleConnectionRow; token: string } | null> {
  const token = crypto.randomUUID();
  const connection = await env.DB.prepare(
    `UPDATE google_calendar_connections
     SET sync_lock_token = ?1, sync_lock_until = datetime('now', '+20 minutes'),
         last_attempted_at = datetime('now'), updated_at = datetime('now')
     WHERE user_id = ?2
       AND connection_generation = ?3
       AND (sync_lock_until IS NULL OR sync_lock_until <= datetime('now'))
     RETURNING *`,
  )
    .bind(token, userId, connectionGeneration)
    .first<GoogleConnectionRow>();
  return connection ? { connection, token } : null;
}

async function releaseSyncLease(env: Env, userId: string, token: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE google_calendar_connections
     SET sync_lock_token = NULL, sync_lock_until = NULL
     WHERE user_id = ?1 AND sync_lock_token = ?2`,
  )
    .bind(userId, token)
    .run();
}

export async function storeGoogleConnection(
  env: Env,
  userId: string,
  sourceId: string,
  email: string,
  refreshToken: string,
): Promise<void> {
  const envelope = await sealSecret(refreshToken, env.GOOGLE_TOKEN_KEK!);
  await env.DB.prepare(
    `INSERT INTO google_calendar_connections
       (user_id, source_id, google_email, refresh_token_enc, sync_token, last_error, updated_at)
     VALUES (?1, ?2, ?3, ?4, NULL, NULL, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET source_id = ?2, google_email = ?3,
       refresh_token_enc = ?4, sync_token = NULL, last_error = NULL,
       last_attempted_at = NULL, next_attempt_at = NULL, failure_count = 0,
       sync_lock_token = NULL, sync_lock_until = NULL,
       sync_generation = sync_generation + 1,
       connection_generation = connection_generation + 1,
       updated_at = datetime('now')`,
  )
    .bind(userId, sourceId, email, envelope)
    .run();
}

export async function runGoogleCalendarSync(
  env: Env,
  userId: string,
  options: { respectBackoff?: boolean } = {},
): Promise<GoogleSyncResult> {
  // Automatic retry respects the next time computed after a failure. The explicit "Atualizar agora" action can
  // still try again: it is an informed choice by the person.
  if (options.respectBackoff) {
    const paused = await env.DB.prepare("SELECT next_attempt_at FROM google_calendar_connections WHERE user_id = ?1")
      .bind(userId)
      .first<{ next_attempt_at: string | null }>();
    if (paused?.next_attempt_at && Date.parse(paused.next_attempt_at) > Date.now())
      return { pulled: 0, pushed: 0, deferred: true };
  }
  const requested = await requestSync(env, userId);
  if (!requested) throw new Error("google_not_connected");
  const lease = await acquireSyncLease(env, userId, requested.connection_generation);
  if (!lease) return { pulled: 0, pushed: 0, busy: true };
  const { connection, token: leaseToken } = lease;
  let pulled = 0;
  let pushed = 0;
  let rerun = false;
  let result: GoogleSyncResult = { pulled: 0, pushed: 0 };

  try {
    const source = await env.DB.prepare("SELECT id FROM sources WHERE id = ?1 AND user_id = ?2 AND type = 'calendar'")
      .bind(connection.source_id, userId)
      .first();
    if (!source) throw new Error("google_source_missing");
    // The account's time zone goes BOTH ways, which is why the old `|| "UTC"` was serious:
    //   • on push it becomes the `timeZone` of the Google event, which the API REQUIRES on recurring events,
    //     because the series is expanded IN it. Sending UTC does not "approximate": it writes wrong recurrence into
    //     the person's calendar, in a system that is not ours to undo.
    //   • on pull it decides the wall time we store and ends up in `agenda_events.time_zone` (lines ~483 and ~519),
    //     so UTC became a PERSISTED time zone the person never chose, and CONTRACTS §7 forbids reinterpreting it
    //     later.
    // Without a valid time zone no sync is possible in either direction. Failing here is visible (becomes
    // `last_error`, then the `error` field of the GET); writing wrong data out there is not.
    const savedTimeZone =
      (
        await env.DB.prepare("SELECT time_zone FROM users WHERE id = ?1")
          .bind(userId)
          .first<{ time_zone: string | null }>()
      )?.time_zone ?? null;
    if (!savedTimeZone || !isValidTimeZone(savedTimeZone)) throw new Error("google_time_zone_unknown");
    const timeZone = savedTimeZone;
    const token = await accessToken(env, connection);
    const dek = await getOrCreateDek(env.DB, env, userId);
    const listed = await listGoogleEvents(token, connection);
    const [eventResult, linkResult] = await env.DB.batch<EventRow | LinkRow>([
      env.DB.prepare("SELECT * FROM agenda_events WHERE user_id = ?1 AND source_id = ?2").bind(
        userId,
        connection.source_id,
      ),
      env.DB.prepare("SELECT * FROM google_calendar_event_links WHERE user_id = ?1 AND source_id = ?2").bind(
        userId,
        connection.source_id,
      ),
    ]);
    const locals = new Map((eventResult.results as EventRow[]).map((row) => [row.id, row]));
    const linksByGoogle = new Map((linkResult.results as LinkRow[]).map((row) => [row.google_event_id, row]));
    const linksByLocal = new Map(
      (linkResult.results as LinkRow[]).filter((row) => row.agenda_event_id).map((row) => [row.agenda_event_id!, row]),
    );

    for (const remote of listed.events) {
      if (!remote.id || remote.recurringEventId) continue; // instance/exception; the master is the series identity
      let link = linksByGoogle.get(remote.id);
      const hintedLocal = remote.extendedProperties?.private?.eutimea_event_id;
      if (!link && hintedLocal && locals.has(hintedLocal)) {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO google_calendar_event_links
             (user_id, source_id, agenda_event_id, google_event_id, google_etag, local_synced_at, google_updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        )
          .bind(
            userId,
            connection.source_id,
            hintedLocal,
            remote.id,
            remote.etag ?? null,
            locals.get(hintedLocal)!.updated_at,
            remote.updated ?? null,
          )
          .run();
        link = {
          user_id: userId,
          source_id: connection.source_id,
          agenda_event_id: hintedLocal,
          google_event_id: remote.id,
          google_etag: remote.etag ?? null,
          local_synced_at: locals.get(hintedLocal)!.updated_at,
          google_updated_at: remote.updated ?? null,
          local_deleted_at: null,
        };
        linksByGoogle.set(remote.id, link);
        linksByLocal.set(hintedLocal, link);
      }

      const local = link?.agenda_event_id ? locals.get(link.agenda_event_id) : undefined;
      if (remote.status === "cancelled") {
        if (link && local && newer(local.updated_at, remote.updated)) {
          const created = await createGoogleEvent(token, connection, await toEvent(dek, local), timeZone);
          await env.DB.batch([
            env.DB.prepare("DELETE FROM google_calendar_event_links WHERE user_id = ?1 AND google_event_id = ?2").bind(
              userId,
              remote.id,
            ),
            env.DB.prepare(
              `INSERT INTO google_calendar_event_links
                 (user_id, source_id, agenda_event_id, google_event_id, google_etag, local_synced_at, google_updated_at)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
            ).bind(
              userId,
              connection.source_id,
              local.id,
              created.id,
              created.etag ?? null,
              local.updated_at,
              created.updated ?? null,
            ),
          ]);
          pushed++;
        } else if (link) {
          const removed = local
            ? await env.DB.prepare("DELETE FROM agenda_events WHERE id = ?1 AND user_id = ?2 AND updated_at = ?3")
                .bind(local.id, userId, local.updated_at)
                .run()
            : null;
          if (!local || (removed?.meta.changes ?? 0) > 0) {
            await env.DB.prepare("DELETE FROM google_calendar_event_links WHERE user_id = ?1 AND google_event_id = ?2")
              .bind(userId, remote.id)
              .run();
            pulled++;
          }
        }
        continue;
      }

      const shaped = localShape(remote, timeZone);
      if (!shaped) continue;
      if (!link) {
        const count = await env.DB.prepare(
          `SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND ${OWN_EVENTS}`,
        )
          .bind(userId)
          .first<{ n: number }>();
        if ((count?.n ?? 0) >= LIMITS.agendaEvents) continue;
        const id = crypto.randomUUID();
        let title = shaped.title;
        let location = shaped.location;
        let titleEnc: string | null = null;
        let locationEnc: string | null = null;
        let enc = 0;
        if (dek) {
          titleEnc = await encryptField(title, dek, "agenda_events", id, "title");
          if (location) locationEnc = await encryptField(location, dek, "agenda_events", id, "location");
          title = "";
          location = location ? "" : null;
          enc = 1;
        }
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO agenda_events
              (id, user_id, source_id, series_id, title, date, start_time, end_time, all_day,
                recurrence_json, payload_json, title_enc, location, location_enc, enc, remind_days, event_kind, birth_year, time_zone)
             VALUES (?1, ?2, ?3, ?1, ?4, ?5, ?6, ?7, ?8, ?9, '{}', ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
          ).bind(
            id,
            userId,
            connection.source_id,
            title,
            shaped.date,
            shaped.start_time,
            shaped.end_time,
            shaped.all_day ? 1 : 0,
            shaped.recurrence ? JSON.stringify(shaped.recurrence) : null,
            titleEnc,
            location,
            locationEnc,
            enc,
            shaped.remind_days,
            shaped.event_kind,
            shaped.birth_year,
            shaped.all_day || !shaped.start_time ? null : timeZone,
          ),
          env.DB.prepare(
            `INSERT INTO google_calendar_event_links
               (user_id, source_id, agenda_event_id, google_event_id, google_etag, local_synced_at, google_updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, datetime('now'), ?6)`,
          ).bind(userId, connection.source_id, id, remote.id, remote.etag ?? null, remote.updated ?? null),
        ]);
        pulled++;
      } else if (local) {
        const localChanged = newer(local.updated_at, link.local_synced_at);
        if (localChanged && newer(local.updated_at, remote.updated)) {
          const updated = await patchGoogleEvent(token, connection, remote.id, await toEvent(dek, local), timeZone);
          await env.DB.prepare(
            `UPDATE google_calendar_event_links SET google_etag = ?1, local_synced_at = ?2,
             google_updated_at = ?3 WHERE user_id = ?4 AND google_event_id = ?5`,
          )
            .bind(updated.etag ?? null, local.updated_at, updated.updated ?? null, userId, remote.id)
            .run();
          pushed++;
        } else if (!link.google_updated_at || newer(remote.updated, link.google_updated_at)) {
          let title = shaped.title;
          let location = shaped.location;
          let titleEnc: string | null = null;
          let locationEnc: string | null = null;
          let enc = 0;
          if (dek) {
            titleEnc = await encryptField(title, dek, "agenda_events", local.id, "title");
            if (location) locationEnc = await encryptField(location, dek, "agenda_events", local.id, "location");
            title = "";
            location = location ? "" : null;
            enc = 1;
          }
          const remoteUpdated = remote.updated ?? new Date().toISOString();
          const changed = await env.DB.prepare(
            `UPDATE agenda_events SET title = ?1, title_enc = ?2, location = ?3, location_enc = ?4,
             enc = ?5, date = ?6, start_time = ?7, end_time = ?8, all_day = ?9, recurrence_json = ?10,
             remind_days = ?11, event_kind = ?12, birth_year = ?13, time_zone = ?14, updated_at = ?15
             WHERE id = ?16 AND user_id = ?17 AND updated_at = ?18`,
          )
            .bind(
              title,
              titleEnc,
              location,
              locationEnc,
              enc,
              shaped.date,
              shaped.start_time,
              shaped.end_time,
              shaped.all_day ? 1 : 0,
              shaped.recurrence ? JSON.stringify(shaped.recurrence) : null,
              shaped.remind_days,
              shaped.event_kind,
              shaped.birth_year,
              shaped.all_day || !shaped.start_time ? null : timeZone,
              remoteUpdated,
              local.id,
              userId,
              local.updated_at,
            )
            .run();
          // A concurrent local edit wins: we do not advance the link over data we did not apply.
          if ((changed.meta.changes ?? 0) > 0) {
            await env.DB.prepare(
              `UPDATE google_calendar_event_links SET google_etag = ?1, local_synced_at = ?2,
               google_updated_at = ?2 WHERE user_id = ?3 AND google_event_id = ?4`,
            )
              .bind(remote.etag ?? null, remoteUpdated, userId, remote.id)
              .run();
            pulled++;
          }
        }
      }
    }

    // Current state after the pull: sends creations, local edits and tombstones that did not come in the delta.
    const [freshEvents, freshLinks] = await env.DB.batch<EventRow | LinkRow>([
      env.DB.prepare("SELECT * FROM agenda_events WHERE user_id = ?1 AND source_id = ?2").bind(
        userId,
        connection.source_id,
      ),
      env.DB.prepare("SELECT * FROM google_calendar_event_links WHERE user_id = ?1 AND source_id = ?2").bind(
        userId,
        connection.source_id,
      ),
    ]);
    const freshLinkByLocal = new Map(
      (freshLinks.results as LinkRow[]).filter((row) => row.agenda_event_id).map((row) => [row.agenda_event_id!, row]),
    );
    for (const link of freshLinks.results as LinkRow[]) {
      if (!link.local_deleted_at) continue;
      await deleteGoogleEvent(token, connection, link.google_event_id);
      await env.DB.prepare("DELETE FROM google_calendar_event_links WHERE user_id = ?1 AND google_event_id = ?2")
        .bind(userId, link.google_event_id)
        .run();
      pushed++;
    }
    for (const row of freshEvents.results as EventRow[]) {
      const link = freshLinkByLocal.get(row.id);
      const event = await toEvent(dek, row);
      if (!link) {
        const created = await createGoogleEvent(token, connection, event, timeZone);
        await env.DB.prepare(
          `INSERT INTO google_calendar_event_links
             (user_id, source_id, agenda_event_id, google_event_id, google_etag, local_synced_at, google_updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        )
          .bind(
            userId,
            connection.source_id,
            row.id,
            created.id,
            created.etag ?? null,
            row.updated_at,
            created.updated ?? null,
          )
          .run();
        pushed++;
      } else if (newer(row.updated_at, link.local_synced_at)) {
        const updated = await patchGoogleEvent(token, connection, link.google_event_id, event, timeZone);
        await env.DB.prepare(
          `UPDATE google_calendar_event_links SET google_etag = ?1, local_synced_at = ?2,
           google_updated_at = ?3 WHERE user_id = ?4 AND google_event_id = ?5`,
        )
          .bind(updated.etag ?? null, row.updated_at, updated.updated ?? null, userId, link.google_event_id)
          .run();
        pushed++;
      }
    }

    await env.DB.prepare(
      `UPDATE google_calendar_connections SET sync_token = ?1, last_synced_at = datetime('now'),
       last_error = NULL, failure_count = 0, next_attempt_at = NULL, updated_at = datetime('now')
       WHERE user_id = ?2 AND connection_generation = ?3 AND sync_lock_token = ?4`,
    )
      .bind(listed.nextSyncToken, userId, connection.connection_generation, leaseToken)
      .run();
    const pending = await env.DB.prepare(
      "SELECT sync_generation FROM google_calendar_connections WHERE user_id = ?1 AND connection_generation = ?2",
    )
      .bind(userId, connection.connection_generation)
      .first<{ sync_generation: number }>();
    rerun = (pending?.sync_generation ?? connection.sync_generation) > connection.sync_generation;
    result = { pulled, pushed };
  } catch (error) {
    const code = error instanceof Error ? error.message.slice(0, 120) : "google_sync_failed";
    const failures = connection.failure_count + 1;
    const minutes = googleCalendarNeedsReconnect(code)
      ? 365 * 24 * 60
      : Math.min(120, 5 * 2 ** Math.min(failures - 1, 5));
    const nextAttempt = new Date(Date.now() + minutes * 60_000).toISOString();
    await env.DB.prepare(
      `UPDATE google_calendar_connections
       SET last_error = ?1, failure_count = ?2, next_attempt_at = ?3, updated_at = datetime('now')
       WHERE user_id = ?4 AND connection_generation = ?5 AND sync_lock_token = ?6`,
    )
      .bind(code, failures, nextAttempt, userId, connection.connection_generation, leaseToken)
      .run();
    throw error;
  } finally {
    await releaseSyncLease(env, userId, leaseToken).catch((error) => {
      console.error("google_calendar_lease_release_failed", userId, error);
    });
  }
  if (rerun) return runGoogleCalendarSync(env, userId);
  return result;
}

/** Cron: keeps changes made in Google arriving even when the person has not opened the app. */
export async function runAllGoogleCalendarSyncs(env: Env): Promise<void> {
  if (!googleCalendarConfigured(env)) return;
  const rows = await env.DB.prepare(
    `SELECT user_id FROM google_calendar_connections
     WHERE next_attempt_at IS NULL OR datetime(next_attempt_at) <= datetime('now')
     ORDER BY COALESCE(last_attempted_at, last_synced_at, created_at)
     LIMIT 10`,
  ).all<{ user_id: string }>();
  for (const row of rows.results ?? []) {
    try {
      await runGoogleCalendarSync(env, row.user_id);
    } catch (error) {
      console.error("google_calendar_cron_failed", row.user_id, error);
    }
  }
}

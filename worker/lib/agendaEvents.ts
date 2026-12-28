import { LIMITS } from "../../shared/limits";
import type { AgendaEvent } from "../../shared/types";
import type { CreateEvent, UpdateEvent } from "../../shared/schemas";
import { parseRemindDays } from "../../shared/reminder";
import type { Env } from "../env";
import { getOrCreateDek, encryptField, decryptField } from "./contentCrypto";
import { sourceAccess } from "./access";

/** Events from subscribed calendars (#75) have their own cap and do not count toward the account's events. */
export const OWN_EVENTS = "source_id NOT IN (SELECT source_id FROM calendar_subscriptions)";

/** Delete the series and its exceptions, retaining the Google link as a deletion tombstone. */
export async function deleteAgendaEvent(
  db: D1Database,
  actorId: string,
  eventId: string,
  expected?: { sourceId: string; date: string; recurrenceJson: string },
  commit: (statements: D1PreparedStatement[]) => Promise<D1Result[]> = (statements) => db.batch(statements),
): Promise<{ ok: true } | { ok: false; error: "not_found" | "conflict" | "read_only" }> {
  const event = await db
    .prepare("SELECT series_id, id, source_id FROM agenda_events WHERE id=?1")
    .bind(eventId)
    .first<{ series_id: string | null; id: string; source_id: string }>();
  if (!event) return { ok: false, error: "not_found" };
  const access = await sourceAccess(db, event.source_id, actorId);
  if (!access) return { ok: false, error: "not_found" };
  if (access.subscribed) return { ok: false, error: "read_only" };
  // A recurrence cutoff can delete only the snapshot it evaluated. Every statement uses
  // the same guard inside the atomic batch, so a mismatch leaves links/exceptions intact.
  const guard = expected
    ? " AND EXISTS (SELECT 1 FROM agenda_events current WHERE current.id=? AND current.user_id=? AND current.source_id=? AND current.date=? AND current.recurrence_json=? AND current.series_id IS ?)"
    : "";
  const expectedValues = expected
    ? [eventId, access.ownerId, expected.sourceId, expected.date, expected.recurrenceJson, event.series_id]
    : [];
  const written = await commit([
    db
      .prepare(
        `UPDATE google_calendar_event_links SET agenda_event_id=NULL, local_deleted_at=datetime('now')
       WHERE user_id=? AND agenda_event_id=?${guard}`,
      )
      .bind(access.ownerId, eventId, ...expectedValues),
    db
      .prepare(`DELETE FROM agenda_exceptions WHERE user_id=? AND series_id=?${guard}`)
      .bind(access.ownerId, event.series_id ?? event.id, ...expectedValues),
    db
      .prepare(`DELETE FROM agenda_events WHERE id=? AND user_id=?${guard}`)
      .bind(eventId, access.ownerId, ...expectedValues),
  ]);
  // D1 includes cascading assignment removals in changes, so a successful delete can exceed 1.
  if (expected && !(written.at(-1)!.meta.changes > 0)) return { ok: false, error: "conflict" };
  return { ok: true };
}

export async function assigneeHasAccess(db: D1Database, sourceId: string, assigneeId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 FROM sources s WHERE s.id = ?1 AND (
       s.user_id = ?2 OR EXISTS (
         SELECT 1 FROM source_members sm WHERE sm.source_id = s.id AND sm.user_id = ?2
       )
     )`,
    )
    .bind(sourceId, assigneeId)
    .first();
  return !!row;
}

export async function taskSourceBelongsToOwner(
  db: D1Database,
  taskSourceId: string,
  ownerId: string,
): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM sources WHERE id = ?1 AND user_id = ?2 AND type = 'tasks'")
    .bind(taskSourceId, ownerId)
    .first();
  return !!row;
}

/** API normalizes birthdays; narrow edits can ignore locked fields and skip empty writes. */
export async function prepareAgendaEventUpdate(
  env: Env,
  actorId: string,
  eventId: string,
  rawBody: UpdateEvent,
  { normalizeBirthday = true, skipEmpty = false }: { normalizeBirthday?: boolean; skipEmpty?: boolean } = {},
): Promise<
  | { ok: true; statements: D1PreparedStatement[]; dek: CryptoKey | null }
  | { ok: false; error: "not_found" | "invalid_assignee" | "invalid_task_source" | "read_only" }
> {
  // resolve the event's source → access (owner OR member) → scope the write to the OWNER
  const evRow = await env.DB.prepare("SELECT source_id, user_id, event_kind FROM agenda_events WHERE id = ?1")
    .bind(eventId)
    .first<{ source_id: string; user_id: string; event_kind: string }>();
  if (!evRow) return { ok: false, error: "not_found" };
  const access = await sourceAccess(env.DB, evRow.source_id, actorId);
  if (!access) return { ok: false, error: "not_found" };
  if (access.subscribed) return { ok: false, error: "read_only" };
  const ownerId = access.ownerId;
  if (rawBody.assignee_id && !(await assigneeHasAccess(env.DB, evRow.source_id, rawBody.assignee_id))) {
    return { ok: false, error: "invalid_assignee" };
  }
  if (rawBody.task_source_id && !(await taskSourceBelongsToOwner(env.DB, rawBody.task_source_id, ownerId))) {
    return { ok: false, error: "invalid_task_source" };
  }
  const birthday = evRow.event_kind === "birthday";
  const body: UpdateEvent =
    birthday && !normalizeBirthday
      ? { ...rawBody, start_time: undefined, end_time: undefined, all_day: undefined }
      : birthday
        ? {
            ...rawBody,
            all_day: true,
            start_time: null,
            end_time: null,
            tone: null,
            recurrence: { freq: "yearly" as const },
          }
        : rawBody;

  // The owner's same DEK encrypts the change and decrypts the HTTP adapter's response.
  const dek = await getOrCreateDek(env.DB, env, ownerId);

  // Milliseconds: an edit made in the same second as the sync still needs to be seen as new.
  const sets: string[] = ["updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"];
  const vals: unknown[] = [];
  let n = 1;

  if (body.title !== undefined) {
    if (dek) {
      const titleEnc = await encryptField(body.title, dek, "agenda_events", eventId, "title");
      sets.push(`title = ?${n}`);
      vals.push("");
      n++;
      sets.push(`title_enc = ?${n}`);
      vals.push(titleEnc);
      n++;
      sets.push(`enc = ?${n}`);
      vals.push(1);
      n++;
    } else {
      sets.push(`title = ?${n}`);
      vals.push(body.title);
      n++;
    }
  }
  if (body.location !== undefined) {
    const nextLocation = body.location?.trim() || null;
    if (dek && nextLocation) {
      const locationEnc = await encryptField(nextLocation, dek, "agenda_events", eventId, "location");
      sets.push(`location = ?${n}`);
      vals.push("");
      n++;
      sets.push(`location_enc = ?${n}`);
      vals.push(locationEnc);
      n++;
      sets.push(`enc = ?${n}`);
      vals.push(1);
      n++;
    } else {
      sets.push(`location = ?${n}`);
      vals.push(nextLocation);
      n++;
      sets.push(`location_enc = ?${n}`);
      vals.push(null);
      n++;
    }
  }
  if (body.task_source_id !== undefined) {
    sets.push(`task_source_id = ?${n}`);
    vals.push(body.task_source_id);
    n++;
  }
  if (body.date !== undefined) {
    sets.push(`date = ?${n}`);
    vals.push(body.date);
    n++;
  }
  if (body.start_time !== undefined) {
    sets.push(`start_time = ?${n}`);
    vals.push(body.start_time);
    n++;
  }
  if (body.end_time !== undefined) {
    sets.push(`end_time = ?${n}`);
    vals.push(body.end_time);
    n++;
  }
  if (body.time_zone !== undefined) {
    sets.push(`time_zone = ?${n}`);
    vals.push(body.time_zone);
    n++;
  }
  if (body.all_day !== undefined) {
    sets.push(`all_day = ?${n}`);
    vals.push(body.all_day ? 1 : 0);
    n++;
  }
  if (body.tone !== undefined) {
    sets.push(`tone = ?${n}`);
    vals.push(body.tone);
    n++;
  }
  if (body.recurrence !== undefined) {
    sets.push(`recurrence_json = ?${n}`);
    vals.push(body.recurrence ? JSON.stringify(body.recurrence) : null);
    n++;
  }
  if (body.birth_year !== undefined) {
    sets.push(`birth_year = ?${n}`);
    vals.push(birthday ? body.birth_year : null);
    n++;
  }
  // removing the reminder means sending null: the column goes back to NULL and the cron stops seeing the event.
  if (body.remind_days !== undefined) {
    sets.push(`remind_days = ?${n}`);
    vals.push(parseRemindDays(body.remind_days));
    n++;
  }

  if (skipEmpty && sets.length === 1 && rawBody.assignee_id === undefined) {
    return { ok: true, statements: [], dek };
  }

  const updateStatements = [
    env.DB.prepare(`UPDATE agenda_events SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`).bind(
      ...vals,
      eventId,
      ownerId,
    ),
  ];
  if (rawBody.assignee_id !== undefined) {
    updateStatements.push(
      rawBody.assignee_id
        ? env.DB.prepare(
            `INSERT INTO agenda_event_assignees (event_id, source_id, user_id, assigned_by, updated_at)
           VALUES (?1, ?2, ?3, ?4, datetime('now'))
           ON CONFLICT(event_id) DO UPDATE SET user_id = ?3, assigned_by = ?4, updated_at = datetime('now')`,
          ).bind(eventId, evRow.source_id, rawBody.assignee_id, actorId)
        : env.DB.prepare("DELETE FROM agenda_event_assignees WHERE event_id = ?1 AND source_id = ?2").bind(
            eventId,
            evRow.source_id,
          ),
    );
  }
  return { ok: true, statements: updateStatements, dek };
}

export interface EventRow {
  id: string;
  user_id: string;
  source_id: string;
  series_id: string | null;
  title: string;
  location: string | null;
  location_enc: string | null;
  task_source_id: string | null;
  event_kind: string;
  birth_year: number | null;
  date: string;
  start_time: string | null;
  end_time: string | null;
  time_zone: string | null;
  all_day: number;
  tone: string | null;
  recurrence_json: string | null;
  payload_json: string;
  // 0030: email reminder lead time, in days. NULL = no reminder (the normal case).
  remind_days: number | null;
  // 0022 (docs/ENCRYPTION.md): the title is Class C. No `enc_mode`: Calendar never had an e2e path, so `enc=1` here
  // ALWAYS means "the Worker encrypted it" (see the migration comment).
  title_enc: string | null;
  enc: number;
  updated_at: string;
}
/**
 * Builds the wire AgendaEvent from the raw row. The title is Class C (0022): with `enc=1` and a DEK available,
 * decrypts here and returns plaintext: the client does not know (nor needs to) that the title went through
 * encryption. `dek` is already resolved by the caller (the DEK belongs to the source OWNER, never to the requester:
 * essential for sharing, CONTRACTS §9).
 */
export async function toEvent(
  dek: CryptoKey | null,
  r: EventRow,
  assigneeId: string | null = null,
): Promise<AgendaEvent> {
  let title = r.title;
  let location = r.location;
  if (r.enc === 1 && r.title_enc && dek) {
    // 0024 · fail closed: a null `dek` HERE with enc=1 no longer happens. An encrypted row implies the account has
    // a DEK in content_keys, and in that case getOrCreateDek THROWS when the KEK is gone (becomes 503
    // encrypted_content_unavailable in worker/index.ts) instead of returning null. The `&& dek` stays as a type
    // safety belt, never as a path that would silently return an empty title.
    title = await decryptField(r.title_enc, dek, "agenda_events", r.id, "title");
  }
  if (r.enc === 1 && r.location_enc && dek) {
    location = await decryptField(r.location_enc, dek, "agenda_events", r.id, "location");
  }
  return {
    id: r.id,
    user_id: r.user_id,
    source_id: r.source_id,
    series_id: r.series_id ?? r.id,
    title,
    location: location || null,
    task_source_id: r.task_source_id ?? null,
    event_kind: r.event_kind === "birthday" ? "birthday" : "event",
    birth_year: r.birth_year,
    assignee_id: assigneeId,
    date: r.date,
    start_time: r.start_time,
    end_time: r.end_time,
    time_zone: r.time_zone ?? null,
    all_day: r.all_day === 1,
    tone: r.tone,
    recurrence: r.recurrence_json ? (JSON.parse(r.recurrence_json) as Record<string, unknown>) : null,
    remind_days: parseRemindDays(r.remind_days),
  };
}

// Returns null when the account has not declared a time zone: without one there is no instant to infer, and the
// event stays as wall-clock time (CONTRACTS §7). Never assume UTC here: that would move the appointment's time as
// soon as the person declared their time zone in Settings.
export async function accountTimeZone(db: D1Database, userId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  return row?.time_zone || null;
}

export async function prepareAgendaEventCreate(
  env: Env,
  actorId: string,
  input: CreateEvent,
  { defaultTimeZone, id: requestedId }: { defaultTimeZone?: string | null; id?: string } = {},
): Promise<
  | { ok: true; id: string; statements: D1PreparedStatement[]; dek: CryptoKey | null }
  | { ok: false; error: "not_found" | "invalid_assignee" | "invalid_task_source" | "limit_reached" | "read_only" }
> {
  const {
    source_id,
    title,
    location,
    task_source_id,
    date,
    start_time,
    end_time,
    time_zone,
    all_day,
    tone,
    recurrence,
    remind_days,
    event_kind,
    birth_year,
    assignee_id,
  } = input;
  const birthday = event_kind === "birthday";
  const storedRecurrence = birthday ? { freq: "yearly" as const } : recurrence;

  // owner OR member of the calendar source creates events; the event stores the OWNER's user_id (the source is the
  // home)
  const access = await sourceAccess(env.DB, source_id, actorId);
  if (!access || access.type !== "calendar") return { ok: false, error: "not_found" };
  if (access.subscribed) return { ok: false, error: "read_only" };
  const ownerId = access.ownerId;
  if (assignee_id && !(await assigneeHasAccess(env.DB, source_id, assignee_id))) {
    return { ok: false, error: "invalid_assignee" };
  }
  if (task_source_id && !(await taskSourceBelongsToOwner(env.DB, task_source_id, ownerId))) {
    return { ok: false, error: "invalid_task_source" };
  }

  // Limit per source OWNER (the events are theirs): same pattern as sources.ts.
  const evCount = await env.DB.prepare(`SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND ${OWN_EVENTS}`)
    .bind(ownerId)
    .first<{ n: number }>();
  if ((evCount?.n ?? 0) >= LIMITS.agendaEvents) return { ok: false, error: "limit_reached" };

  const id = requestedId ?? crypto.randomUUID();

  // 0022 · mandatory, no-ceremony encryption: if encryption is on, the event is born encrypted ('server' regime)
  // and a plaintext instant is never stored in the database. The DEK belongs to the source OWNER (ownerId), never
  // to the requester: essential for sharing (CONTRACTS §9).
  const dek = await getOrCreateDek(env.DB, env, ownerId);
  let storeTitle = title;
  let storeLocation = location?.trim() || null;
  let titleEnc: string | null = null;
  let locationEnc: string | null = null;
  let encFlag = 0;
  if (dek) {
    titleEnc = await encryptField(title, dek, "agenda_events", id, "title");
    if (storeLocation) locationEnc = await encryptField(storeLocation, dek, "agenda_events", id, "location");
    storeTitle = "";
    storeLocation = storeLocation ? "" : null;
    encFlag = 1;
  }

  const statements = [
    env.DB.prepare(
      `INSERT INTO agenda_events
       (id, user_id, source_id, series_id, title, location, location_enc, task_source_id,
        date, start_time, end_time, time_zone, all_day, tone, recurrence_json, title_enc, enc, remind_days, event_kind, birth_year)
     VALUES (?1, ?2, ?3, ?1, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`,
    ).bind(
      id,
      ownerId,
      source_id,
      storeTitle,
      storeLocation,
      locationEnc,
      task_source_id ?? null,
      date,
      birthday ? null : (start_time ?? null),
      birthday ? null : (end_time ?? null),
      birthday || all_day || !start_time
        ? null
        : (time_zone ?? (defaultTimeZone === undefined ? await accountTimeZone(env.DB, actorId) : defaultTimeZone)),
      birthday || all_day ? 1 : 0,
      birthday ? null : (tone ?? null),
      storedRecurrence ? JSON.stringify(storedRecurrence) : null,
      titleEnc,
      encFlag,
      parseRemindDays(remind_days),
      birthday ? "birthday" : "event",
      birthday ? (birth_year ?? null) : null,
    ),
  ];
  if (assignee_id) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO agenda_event_assignees (event_id, source_id, user_id, assigned_by)
       VALUES (?1, ?2, ?3, ?4)`,
      ).bind(id, source_id, assignee_id, actorId),
    );
  }
  return { ok: true, id, statements, dek };
}

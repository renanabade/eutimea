// worker/routes/agenda.ts: calendar, the ONLY source that writes its own rows (CONTRACTS §7). Recurrence is
// MATERIALIZED IN MEMORY (shared/recurrence.ts): never pre-write N occurrences. Per-occurrence exceptions decide
// "this day" vs "the whole series".
//
// SHARED (§9): scope goes through sourceAccess (owner OR member), never through the requester's user_id. Events
// store the OWNER's user_id (access.ts convention); reads and writes resolve the owner via sourceAccess and scope
// by ownerId, so a couple shares the calendar without leaking.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import type { AgendaOccurrence } from "../../shared/types";
import {
  createEventSchema,
  updateEventSchema,
  createExceptionSchema,
  agendaIcsPreviewSchema,
  agendaIcsImportSchema,
  agendaIcsExportSchema,
  agendaIcsFetchSchema,
} from "../../shared/schemas";
import { fetchCalendarLink } from "../lib/calendarFetch";
import { loadExportItems } from "../lib/calendarExport";
import { exceptionMovedTo, expandSeries, type Recurrence, type RecurrenceException } from "../../shared/recurrence";
import { parseIcs, serializeIcs, type ParsedIcsEvent, type IcsExportEvent } from "../../shared/ics";
import { sourceKey } from "../../shared/keys";
import { sourceAccess } from "../lib/access";
import {
  OWN_EVENTS,
  accountTimeZone,
  deleteAgendaEvent,
  prepareAgendaEventCreate,
  prepareAgendaEventUpdate,
  toEvent,
  type EventRow,
} from "../lib/agendaEvents";
import { LIMITS } from "../../shared/limits";
import { getOrCreateDek, encryptField, decryptField } from "../lib/contentCrypto";
import { convertWallTime } from "../../shared/zonedTime";
import { isValidTimeZone } from "../../shared/region";

import { upsertAgendaException } from "../lib/agendaExceptions";

export const agendaRoutes = new Hono<AppBindings>();

interface ExceptionRow {
  id: string;
  series_id: string;
  original_date: string;
  action: string;
  payload_json: string;
  // 0022: the "just this day" title moves from payload_json to here when encrypted; the rest of the payload
  // (start_time/end_time/all_day/tone) stays plaintext: the Worker must read it to expand the series (CONTRACTS
  // §7).
  title_enc: string | null;
  location_enc: string | null;
  enc: number;
}

const safeParse = (s: string | null): Record<string, unknown> => {
  if (!s) return {};
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};

// Generous yearly view: the front end asks for at most 42 days (month = 6 weeks) and Today asks for 1 day. 370
// leaves room for any legitimate yearly view without letting a forged range (e.g. to=9999-12-31) run expandSeries
// up to HARD_CAP=10000 per series (cheap DoS).
const MAX_RANGE_DAYS = 370;

// `source_ids` comes in through the URL: without a cap, a forged `IN (...)` of a thousand items becomes an
// expensive query for free. The per-account source limit (LIMITS.sources) is the natural floor of what is
// legitimate to ask.
const MAX_SOURCES_PER_READ = LIMITS.sources;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

type IcsPreviewState = "ready" | "duplicate" | "conflict" | "unsupported";
interface IcsPreviewEvent extends ParsedIcsEvent {
  state: IcsPreviewState;
  conflict_with: string | null;
}

/** ms epoch (UTC midnight) of a REAL 'YYYY-MM-DD', or null if the format/date does not exist. */
const isoDayToUtc = (s: string): number | null => {
  if (!ISO_DAY.test(s)) return null;
  const [y, mo, d] = s.split("-").map(Number);
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return t;
};

function eventSignature(
  event: Pick<ParsedIcsEvent, "title" | "location" | "date" | "start_time" | "end_time" | "all_day" | "recurrence">,
): string {
  return JSON.stringify([
    event.title.trim().toLocaleLowerCase(),
    event.location?.trim().toLocaleLowerCase() ?? null,
    event.date,
    event.start_time,
    event.end_time,
    event.all_day,
    event.recurrence ?? null,
  ]);
}

function conflictSignature(event: Pick<ParsedIcsEvent, "date" | "start_time" | "all_day">): string {
  return JSON.stringify([event.date, event.all_day ? "all-day" : event.start_time]);
}

/**
 * The TARGET time zone of the import: the file carries TZID/Z and needs a destination to become wall time
 * (CONTRACTS §7). The cascade is account → edge, ending in `null`, never UTC.
 *
 * The UTC that was here was not an honest guess, it was the wrong time in disguise: a Brazilian account imported an
 * .ics and got its appointments three hours out of place. RFC 5545 §3.3.5 says the opposite of what we did: a time
 * without a zone is read in the zone of WHOEVER RECEIVES it.
 *
 * `request.cf.timezone` is the IANA zone Cloudflare derives from the IP, available on all plans. It is a
 * geolocation guess, so it serves only as the conversion target in this request; `users.time_zone` is still written
 * by sign-up/Settings, with the zone the browser reports.
 */
function edgeTimeZone(c: { req: { raw: Request } }): string | null {
  const zone = (c.req.raw as { cf?: { timezone?: string } }).cf?.timezone;
  return zone && isValidTimeZone(zone) ? zone : null;
}

async function resolveImportTimeZone(
  db: D1Database,
  userId: string,
  c: { req: { raw: Request } },
): Promise<string | null> {
  const saved = await accountTimeZone(db, userId);
  if (saved && isValidTimeZone(saved)) return saved;
  return edgeTimeZone(c);
}

async function previewIcsEvents(
  db: D1Database,
  env: AppBindings["Bindings"],
  userId: string,
  sourceId: string,
  content: string,
  timeZone: string,
): Promise<{
  name: string | null;
  events: IcsPreviewEvent[];
  ownerId: string;
  dek: CryptoKey | null;
  timeZone: string;
} | null> {
  const access = await sourceAccess(db, sourceId, userId);
  // A subscribed calendar is read-only: nothing is imported into it (#75).
  if (!access || access.type !== "calendar" || access.subscribed) return null;
  const ownerId = access.ownerId;
  const dek = await getOrCreateDek(db, env, ownerId);
  const parsed = parseIcs(content, timeZone);
  const rows = (
    await db
      .prepare("SELECT * FROM agenda_events WHERE user_id = ?1 AND source_id = ?2")
      .bind(ownerId, sourceId)
      .all<EventRow>()
  ).results;

  const exact = new Map<string, string>();
  const byUid = new Map<string, string>();
  const conflicts = new Map<string, string>();
  for (const row of rows) {
    const event = await toEvent(dek, row);
    const shaped = { ...event, recurrence: event.recurrence as ParsedIcsEvent["recurrence"] };
    exact.set(eventSignature(shaped), event.title);
    conflicts.set(conflictSignature(shaped), event.title);
    const uid = safeParse(row.payload_json).ics_uid;
    if (typeof uid === "string" && uid) byUid.set(uid, event.title);
  }

  const events = parsed.events.map<IcsPreviewEvent>((event) => {
    if (event.issues.length) return { ...event, state: "unsupported", conflict_with: null };
    const duplicateTitle = byUid.get(event.uid) ?? exact.get(eventSignature(event));
    if (duplicateTitle) return { ...event, state: "duplicate", conflict_with: duplicateTitle };
    const conflictTitle = conflicts.get(conflictSignature(event));
    if (conflictTitle) return { ...event, state: "conflict", conflict_with: conflictTitle };
    return { ...event, state: "ready", conflict_with: null };
  });
  return { name: parsed.name, events, ownerId, dek, timeZone };
}

// GET /?source_id(s)&from&to: expands the series of the source(s) over the range [from, to] (inclusive).
//
// PERFORMANCE (measured in production 2026-08-12: one D1 round trip costs ~130ms from Brazil, with the primary in
// Newark: 160ms with no query, 292ms with one). The screen opened one request PER CALENDAR, each paying FOUR round
// trips in a row: session, `sourceAccess`, DEK and only then the data. Today:
//   • `scope=calendars`: "all my calendars", without having to say which. This is what kills the WATERFALL: before,
//     the client could only ask for the calendar after /sources said the ids, and that wait was a whole request
//     (~420ms) in the critical path;
//   • `source_ids`: explicit list, for whoever already knows which ones;
//   • `source_id`: just one, old contract intact, including 404 for those without access.
// AUTHORIZATION is a subquery inside the data query: no row comes out without passing the owner-or-member filter
// (§9) and one more round trip disappears. Two remain: session + batch.
agendaRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.query("source_id");
  const sourceIdsRaw = c.req.query("source_ids");
  const todosOsCalendarios = c.req.query("scope") === "calendars";
  const from = c.req.query("from");
  const to = c.req.query("to");
  if ((!sourceId && !sourceIdsRaw && !todosOsCalendarios) || !from || !to) {
    return c.json({ error: "missing_params" }, 400);
  }

  // cap on sources per request: the list comes from the URL, so it cannot become an unbounded IN (...)
  const requested = todosOsCalendarios
    ? []
    : sourceIdsRaw
      ? [
          ...new Set(
            sourceIdsRaw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ]
      : [sourceId!];
  if (!todosOsCalendarios && (requested.length === 0 || requested.length > MAX_SOURCES_PER_READ)) {
    return c.json({ error: "invalid_range" }, 422);
  }

  // Validates/limits the range BEFORE touching the database: refuses an unreal date, an inverted or too wide range
  // (otherwise a forged range makes expandSeries sweep up to HARD_CAP per series → 500/DoS).
  const fromT = isoDayToUtc(from);
  const toT = isoDayToUtc(to);
  if (fromT === null || toT === null) return c.json({ error: "invalid_range" }, 422);
  const spanDays = (toT - fromT) / 86_400_000;
  if (spanDays < 0 || spanDays > MAX_RANGE_DAYS) return c.json({ error: "invalid_range" }, 422);
  const isoAround = (epoch: number) => new Date(epoch).toISOString().slice(0, 10);
  // An instant may fall on the previous/next day for the reader. Expanding one day at each end avoids losing the
  // event before projection; the response is filtered back to the requested range.
  const queryFrom = isoAround(fromT - 86_400_000);
  const queryTo = isoAround(toT + 86_400_000);

  // §9 INSIDE the query: `visiveis` is the subquery "the sources I can read, as owner or member". Every read below
  // goes through it, so no row slips out by oversight: it is the same guarantee as `sourceAccess`, without the
  // extra database round trip. In `scope=calendars` the slice is by TYPE instead of by list: the server already
  // knows which calendars belong to the requester, and that is precisely why the client no longer has to wait for
  // /sources before asking.
  const ph = requested.map((_, i) => `?${i + 2}`).join(",");
  const recorte = todosOsCalendarios ? "s.type = 'calendar'" : `s.id IN (${ph})`;
  const visiveis = `SELECT s.id FROM sources s
     LEFT JOIN source_members m ON m.source_id = s.id AND m.user_id = ?1
     WHERE ${recorte} AND (s.user_id = ?1 OR m.user_id IS NOT NULL)`;

  // The [from, to] window cuts ONE-OFF events from the past and distant future, which used to all come in every
  // time the screen opened. A series (including birthdays, which store freq=yearly) always stays: a weekly one from
  // 2024 still produces an occurrence today, and expandSeries decides in memory. A 'modify' exception never changes
  // the occurrence DATE (the override changes title/time/location), so nothing enters the range through that door.
  const janela = `(e.recurrence_json IS NOT NULL OR e.date BETWEEN ?${requested.length + 2} AND ?${requested.length + 3})`;
  const args = [userId, ...requested, queryFrom, queryTo];

  const [evRes, exRes, assigneeRes] = await c.env.DB.batch<
    EventRow | ExceptionRow | { event_id: string; user_id: string }
  >([
    c.env.DB.prepare(`SELECT e.* FROM agenda_events e WHERE e.source_id IN (${visiveis}) AND ${janela}`).bind(...args),
    c.env.DB.prepare(
      `SELECT ax.id, ax.series_id, ax.original_date, ax.action, ax.payload_json, ax.title_enc, ax.location_enc, ax.enc
       FROM agenda_exceptions ax
       WHERE ax.series_id IN (SELECT e.id FROM agenda_events e WHERE e.source_id IN (${visiveis}))`,
    ).bind(userId, ...requested),
    c.env.DB.prepare(`SELECT event_id, user_id FROM agenda_event_assignees WHERE source_id IN (${visiveis})`).bind(
      userId,
      ...requested,
    ),
  ]);

  const events = evRes.results as EventRow[];
  // asking for a source that does not exist (or belongs to another account) returns no events; with ONE source
  // requested the old contract holds: 404, without saying whether it exists and belongs to someone else (§9).
  if (events.length === 0 && sourceId && !sourceIdsRaw) {
    const access = await sourceAccess(c.env.DB, sourceId, userId);
    if (!access) return c.json({ error: "not_found" }, 404);
  }
  const exceptions = exRes.results as ExceptionRow[];
  const assignees = new Map(
    (assigneeRes.results as { event_id: string; user_id: string }[]).map((row) => [row.event_id, row.user_id]),
  );

  // 0022: the DEK belongs to the event's OWNER (never to whoever asks): a member reading the shared calendar
  // decrypts with the owner's key, exactly as writing.ts already does for the shared Notebook. With several sources
  // in one request, there may be several owners; getOrCreateDek caches per isolate.
  const deks = new Map<string, Awaited<ReturnType<typeof getOrCreateDek>>>();
  for (const dono of new Set(events.map((e) => e.user_id))) {
    deks.set(dono, await getOrCreateDek(c.env.DB, c.env, dono));
  }

  const exBySeries = new Map<string, ExceptionRow[]>();
  for (const ex of exceptions) {
    const list = exBySeries.get(ex.series_id) ?? [];
    list.push(ex);
    exBySeries.set(ex.series_id, list);
  }

  const occurrences: AgendaOccurrence[] = [];
  // The active device asks for the calendar projected into the zone it is in, without saving a manual preference.
  // `users.time_zone` is only the last context available for jobs with the app closed. This parameter changes only
  // the projection of THIS read; an invalid value is silently ignored, because a crooked context must never prevent
  // the calendar from opening.
  const lens = c.req.query("viewer_tz");
  const viewerTimeZone = lens && isValidTimeZone(lens) ? lens : await accountTimeZone(c.env.DB, userId);

  for (const row of events) {
    const dek = deks.get(row.user_id) ?? null;
    const ev = await toEvent(dek, row, assignees.get(row.id) ?? null);
    const seriesExceptions = exBySeries.get(ev.series_id) ?? [];
    const ruleExceptions: RecurrenceException[] = seriesExceptions.map((e) => ({
      original_date: e.original_date,
      action: e.action as "cancel" | "modify",
      moved_to: e.action === "modify" ? exceptionMovedTo(safeParse(e.payload_json)) : null,
    }));
    const rule = (ev.recurrence as Recurrence | null) ?? null;
    const occ = expandSeries(ev.date, rule, queryFrom, queryTo, ruleExceptions);

    // map of overrides for 'modify' days. 0022: the "just this day" title may live in title_enc (row encrypted by
    // this same Worker) OR embedded in payload_json in plaintext (old row, from before this migration/backfill):
    // both formats coexist until the backfill runs.
    const overrides = new Map<string, Record<string, unknown>>();
    for (const e of seriesExceptions) {
      if (e.action !== "modify") continue;
      const parsed = safeParse(e.payload_json);
      if (e.enc === 1 && e.title_enc && dek) {
        parsed.title = await decryptField(e.title_enc, dek, "agenda_exceptions", e.id, "title");
      }
      if (e.enc === 1 && e.location_enc && dek) {
        parsed.location = await decryptField(e.location_enc, dek, "agenda_exceptions", e.id, "location");
      }
      overrides.set(e.original_date, parsed);
    }

    for (const o of occ) {
      const ov = o.modified ? (overrides.get(o.original_date) ?? {}) : {};
      const startTime = ov.start_time !== undefined ? (ov.start_time as string | null) : ev.start_time;
      const endTime = ov.end_time !== undefined ? (ov.end_time as string | null) : ev.end_time;
      const allDay = typeof ov.all_day === "boolean" ? ov.all_day : ev.all_day;
      const viewerStart =
        !allDay && startTime && ev.time_zone && viewerTimeZone
          ? convertWallTime(o.date, startTime, ev.time_zone, viewerTimeZone)
          : null;
      const viewerEnd =
        !allDay && endTime && ev.time_zone && viewerTimeZone
          ? convertWallTime(o.date, endTime, ev.time_zone, viewerTimeZone)
          : null;
      const viewerDate = viewerStart?.date ?? o.date;
      if (viewerDate < from || viewerDate > to) continue;
      // The projection only EXISTS when it actually moves the clock. Same zone (or a different zone with the same
      // offset, like São Paulo and Buenos Aires) returns the time itself, and sending that as "viewer_*" made the
      // screen print "America/Sao_Paulo" under an event that is in the home zone. Whoever reads the response can
      // trust it: viewer_* present = shifted reading.
      const shifted = !!viewerStart && (viewerStart.date !== o.date || viewerStart.time !== startTime);
      occurrences.push({
        event_id: ev.id,
        series_id: ev.series_id,
        source_id: ev.source_id,
        date: o.date,
        ...(o.original_date !== o.date ? { original_date: o.original_date } : {}),
        title: typeof ov.title === "string" ? ov.title : ev.title,
        location: ov.location !== undefined ? (ov.location as string | null) : ev.location,
        task_source_id: ev.task_source_id,
        event_kind: ev.event_kind,
        birth_year: ev.birth_year,
        assignee_id: ev.assignee_id,
        start_time: startTime,
        end_time: endTime,
        time_zone: ev.time_zone ?? null,
        ...(shifted
          ? { viewer_date: viewerDate, viewer_start_time: viewerStart!.time, viewer_end_time: viewerEnd?.time ?? null }
          : {}),
        // the "just this day" override also applies to all_day (previously the server discarded the all_day of the
        // modify exception and the day inherited the series').
        all_day: allDay,
        tone: ov.tone !== undefined ? (ov.tone as string | null) : ev.tone,
        modified: o.modified,
        source_key: sourceKey(ev.source_id, o.original_date, ev.id),
        recurrence: ev.recurrence,
        remind_days: ev.remind_days,
      });
    }
  }

  occurrences.sort(
    (a, b) =>
      (a.viewer_date ?? a.date).localeCompare(b.viewer_date ?? b.date) ||
      (a.viewer_start_time ?? a.start_time ?? "").localeCompare(b.viewer_start_time ?? b.start_time ?? ""),
  );

  return c.json({ occurrences });
});

// POST /ics/preview: reads without writing. The UI only offers selection after this response.
agendaRoutes.post("/ics/preview", zValidator("json", agendaIcsPreviewSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, content } = c.req.valid("json");
  const timeZone = await resolveImportTimeZone(c.env.DB, userId, c);
  if (!timeZone) return c.json({ error: "time_zone_unknown" }, 409);
  const preview = await previewIcsEvents(c.env.DB, c.env, userId, source_id, content, timeZone);
  if (!preview) return c.json({ error: "not_found" }, 404);
  const counts = preview.events.reduce((out, event) => ({ ...out, [event.state]: out[event.state] + 1 }), {
    ready: 0,
    conflict: 0,
    duplicate: 0,
    unsupported: 0,
  } as Record<IcsPreviewState, number>);
  return c.json({ name: preview.name, events: preview.events, counts });
});

// POST /ics/fetch: the public link (iCloud) becomes the SAME preview as a hand-picked file.
//
// Someone with only an iPhone cannot export an .ics: the Calendar app does not export and neither does iCloud.com.
// What remains is the "Public Calendar", which is an address serving ICS. Fetching it is what makes import exist on
// the phone, and it is the only route in the product where the server fetches an address that came from outside.
// Hence the fence: host screening before the fetch, redirects revalidated at each hop, size cap, short timeout and
// the body having to be a calendar. The response returns `content` too because the import rereads the same text to
// recompute duplicates/conflicts: the same contract as the file, without a second trip to the network.
agendaRoutes.post("/ics/fetch", zValidator("json", agendaIcsFetchSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, url } = c.req.valid("json");

  // Access to the source is checked BEFORE fetching: without this, any logged-in account would use the route as a
  // third-party fetcher even with no calendar at all.
  const access = await sourceAccess(c.env.DB, source_id, userId);
  if (!access || access.type !== "calendar") return c.json({ error: "not_found" }, 404);
  if (access.subscribed) return c.json({ error: "read_only" }, 403);

  const fetched = await fetchCalendarLink(c.env, url);
  if (!fetched.ok) return c.json({ error: fetched.error }, fetched.status);
  if ("notModified" in fetched) return c.json({ error: "link_unreachable" }, 502);
  const content = fetched.content;

  const timeZone = await resolveImportTimeZone(c.env.DB, userId, c);
  if (!timeZone) return c.json({ error: "time_zone_unknown" }, 409);
  const preview = await previewIcsEvents(c.env.DB, c.env, userId, source_id, content, timeZone);
  if (!preview) return c.json({ error: "not_found" }, 404);
  const counts = preview.events.reduce((out, event) => ({ ...out, [event.state]: out[event.state] + 1 }), {
    ready: 0,
    conflict: 0,
    duplicate: 0,
    unsupported: 0,
  } as Record<IcsPreviewState, number>);
  return c.json({ name: preview.name, events: preview.events, counts, content });
});

// POST /ics/import: reopens the SAME file, recomputes duplicates/conflicts and only then writes.
agendaRoutes.post("/ics/import", zValidator("json", agendaIcsImportSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, content, selected_ids, conflict_strategy } = c.req.valid("json");
  const timeZone = await resolveImportTimeZone(c.env.DB, userId, c);
  if (!timeZone) return c.json({ error: "time_zone_unknown" }, 409);
  const preview = await previewIcsEvents(c.env.DB, c.env, userId, source_id, content, timeZone);
  if (!preview) return c.json({ error: "not_found" }, 404);

  const selected = new Set(selected_ids);
  const candidates = preview.events.filter((event) => selected.has(event.id));
  const accepted = candidates.filter(
    (event) => event.state === "ready" || (event.state === "conflict" && conflict_strategy === "keep_both"),
  );
  const currentEvents = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND ${OWN_EVENTS}`,
  )
    .bind(preview.ownerId)
    .first<{ n: number }>();
  if ((currentEvents?.n ?? 0) + accepted.length > LIMITS.agendaEvents)
    return c.json({ error: "limit_reached", limit: "agendaEvents" }, 422);

  const exceptionTotal = accepted.reduce((n, event) => n + event.exclusions.length + event.modifications.length, 0);
  const currentExceptions = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1")
    .bind(preview.ownerId)
    .first<{ n: number }>();
  if ((currentExceptions?.n ?? 0) + exceptionTotal > LIMITS.agendaExceptions)
    return c.json({ error: "limit_reached", limit: "agendaExceptions" }, 422);

  const statements: D1PreparedStatement[] = [];
  for (const event of accepted) {
    const id = crypto.randomUUID();
    let storeTitle = event.title;
    let storeLocation = event.location;
    let titleEnc: string | null = null;
    let locationEnc: string | null = null;
    let enc = 0;
    if (preview.dek) {
      titleEnc = await encryptField(event.title, preview.dek, "agenda_events", id, "title");
      if (event.location)
        locationEnc = await encryptField(event.location, preview.dek, "agenda_events", id, "location");
      storeTitle = "";
      storeLocation = event.location ? "" : null;
      enc = 1;
    }
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO agenda_events
         (id, user_id, source_id, series_id, title, date, start_time, end_time, all_day, tone,
          recurrence_json, payload_json, title_enc, location, location_enc, enc, remind_days, time_zone)
       VALUES (?1, ?2, ?3, ?1, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`,
      ).bind(
        id,
        preview.ownerId,
        source_id,
        storeTitle,
        event.date,
        event.start_time,
        event.end_time,
        event.all_day ? 1 : 0,
        event.recurrence ? JSON.stringify(event.recurrence) : null,
        JSON.stringify({ ics_uid: event.uid }),
        titleEnc,
        storeLocation,
        locationEnc,
        enc,
        // the file's VALARM becomes a reminder here (approximated to 0/1/2 days, see shared/ics.ts)
        event.remind_days,
        event.all_day || !event.start_time ? null : preview.timeZone,
      ),
    );

    for (const originalDate of event.exclusions) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO agenda_exceptions (id, user_id, series_id, original_date, action, payload_json, enc)
         VALUES (?1, ?2, ?3, ?4, 'cancel', '{}', 0)`,
        ).bind(crypto.randomUUID(), preview.ownerId, id, originalDate),
      );
    }
    for (const modification of event.modifications) {
      const exceptionId = crypto.randomUUID();
      let modificationTitleEnc: string | null = null;
      let modificationLocationEnc: string | null = null;
      let modificationEnc = 0;
      const payload: Record<string, unknown> = {
        start_time: modification.start_time,
        end_time: modification.end_time,
        all_day: modification.all_day,
        ...(modification.date ? { date: modification.date } : {}),
      };
      if (preview.dek) {
        modificationTitleEnc = await encryptField(
          modification.title,
          preview.dek,
          "agenda_exceptions",
          exceptionId,
          "title",
        );
        if (modification.location)
          modificationLocationEnc = await encryptField(
            modification.location,
            preview.dek,
            "agenda_exceptions",
            exceptionId,
            "location",
          );
        modificationEnc = 1;
      } else {
        payload.title = modification.title;
        payload.location = modification.location;
      }
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO agenda_exceptions
           (id, user_id, series_id, original_date, action, payload_json, title_enc, location_enc, enc)
         VALUES (?1, ?2, ?3, ?4, 'modify', ?5, ?6, ?7, ?8)`,
        ).bind(
          exceptionId,
          preview.ownerId,
          id,
          modification.original_date,
          JSON.stringify(payload),
          modificationTitleEnc,
          modificationLocationEnc,
          modificationEnc,
        ),
      );
    }
  }
  if (statements.length) await c.env.DB.batch(statements);

  return c.json({
    imported: accepted.length,
    skipped_duplicates: candidates.filter((event) => event.state === "duplicate").length,
    skipped_conflicts:
      candidates.filter((event) => event.state === "conflict").length -
      (conflict_strategy === "keep_both" ? accepted.filter((event) => event.state === "conflict").length : 0),
    skipped_unsupported: candidates.filter((event) => event.state === "unsupported").length,
  });
});

// POST /ics/export: readable file generated on the server, where titles can already be decrypted.
agendaRoutes.post("/ics/export", zValidator("json", agendaIcsExportSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, scope, from, to, event_ids } = c.req.valid("json");
  if (scope === "range") {
    const fromT = isoDayToUtc(from!);
    const toT = isoDayToUtc(to!);
    const spanDays = fromT === null || toT === null ? -1 : (toT - fromT) / 86_400_000;
    if (fromT === null || toT === null || spanDays < 0 || spanDays > MAX_RANGE_DAYS)
      return c.json({ error: "invalid_range" }, 422);
  }
  const access = await sourceAccess(c.env.DB, source_id, userId);
  if (!access || access.type !== "calendar") return c.json({ error: "not_found" }, 404);
  const selected = new Set(event_ids ?? []);
  const out: IcsExportEvent[] = [];
  for (const item of await loadExportItems(c.env, access.ownerId, [source_id])) {
    if (scope === "selected" && !selected.has(item.id)) continue;
    if (
      scope === "range" &&
      expandSeries(item.ics.date, item.ics.recurrence as Recurrence | null, from!, to!, item.ruleExceptions).length ===
        0
    )
      continue;
    out.push(item.ics);
  }
  const body = serializeIcs(out, "eutimea");
  return c.body(body, 200, {
    "content-type": "text/calendar; charset=utf-8",
    "content-disposition": 'attachment; filename="eutimea-agenda.ics"',
    "cache-control": "no-store",
  });
});

// POST /events: creates an event (single or recurring). series_id = the master's id.
agendaRoutes.post("/events", zValidator("json", createEventSchema), async (c) => {
  const body = c.req.valid("json");
  const prepared = await prepareAgendaEventCreate(c.env, c.var.userId, body);
  if (!prepared.ok) {
    if (prepared.error === "not_found") return c.json({ error: prepared.error }, 404);
    if (prepared.error === "read_only") return c.json({ error: prepared.error }, 403);
    if (prepared.error === "limit_reached") return c.json({ error: prepared.error, limit: "agendaEvents" }, 422);
    return c.json({ error: prepared.error }, 422);
  }
  await c.env.DB.batch(prepared.statements);
  const row = await c.env.DB.prepare("SELECT * FROM agenda_events WHERE id = ?1").bind(prepared.id).first<EventRow>();
  return c.json({ event: await toEvent(prepared.dek, row!, body.assignee_id ?? null) }, 201);
});

// PATCH /events/:id: edits the WHOLE series (title/time/tone/recurrence).
agendaRoutes.patch("/events/:id", zValidator("json", updateEventSchema), async (c) => {
  const eventId = c.req.param("id");
  const prepared = await prepareAgendaEventUpdate(c.env, c.var.userId, eventId, c.req.valid("json"));
  if (!prepared.ok)
    return c.json(
      { error: prepared.error },
      prepared.error === "not_found" ? 404 : prepared.error === "read_only" ? 403 : 422,
    );
  await c.env.DB.batch(prepared.statements);
  const row = await c.env.DB.prepare("SELECT * FROM agenda_events WHERE id = ?1").bind(eventId).first<EventRow>();
  const assigned = await c.env.DB.prepare("SELECT user_id FROM agenda_event_assignees WHERE event_id = ?1")
    .bind(eventId)
    .first<{ user_id: string }>();
  return c.json({ event: await toEvent(prepared.dek, row!, assigned?.user_id ?? null) });
});

// DELETE /events/:id: deletes the whole series (+ its exceptions).
agendaRoutes.delete("/events/:id", async (c) => {
  const userId = c.var.userId;
  const eventId = c.req.param("id");

  const result = await deleteAgendaEvent(c.env.DB, userId, eventId);
  if (!result.ok) return c.json({ error: result.error }, result.error === "read_only" ? 403 : 404);

  return c.json({ deleted: true });
});

// POST /exceptions: cancels or modifies ONE occurrence (this day, not the series).
agendaRoutes.post("/exceptions", zValidator("json", createExceptionSchema), async (c) => {
  const result = await upsertAgendaException(c.env, c.var.userId, c.req.valid("json"));
  if (!result.ok) {
    if (result.error === "not_found") return c.json({ error: result.error }, 404);
    if (result.error === "read_only") return c.json({ error: result.error }, 403);
    if (result.error === "conflict") return c.json({ error: result.error }, 409);
    return c.json({ error: result.error, limit: "agendaExceptions" }, 422);
  }
  return c.json({ ok: true });
});

// DELETE /exceptions: removes an exception (the occurrence goes back to the series default).
agendaRoutes.delete("/exceptions", async (c) => {
  const userId = c.var.userId;
  const seriesId = c.req.query("series_id");
  const originalDate = c.req.query("original_date");
  if (!seriesId || !originalDate) return c.json({ error: "missing_params" }, 400);

  // resolves the series source → access; scopes the delete by the OWNER
  const serRow = await c.env.DB.prepare("SELECT source_id, user_id FROM agenda_events WHERE series_id = ?1 LIMIT 1")
    .bind(seriesId)
    .first<{ source_id: string; user_id: string }>();
  if (!serRow) return c.json({ deleted: true }); // no longer exists: idempotent
  const access = await sourceAccess(c.env.DB, serRow.source_id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  await c.env.DB.prepare("DELETE FROM agenda_exceptions WHERE user_id = ?1 AND series_id = ?2 AND original_date = ?3")
    .bind(access.ownerId, seriesId, originalDate)
    .run();

  return c.json({ deleted: true });
});

// POST /enc/backfill: batch-converts events and exceptions STILL in plaintext (enc=0) to the 'server' regime (same
// pattern as worker/routes/writing.ts). Scoped directly by user_id: events and exceptions always store the user_id
// of the source OWNER (never of a member editing a shared calendar), so running "over my rows" covers exactly what
// this account has authority to encrypt (CONTRACTS §9). Resumable: one batch per call; the caller repeats until
// `remaining` reaches 0. The same `WHERE enc = 0` guard makes the race with a concurrent write harmless (a row
// touched between SELECT and UPDATE is already enc=1 and the UPDATE simply does not find it).
const AGENDA_BACKFILL_BATCH = 50;
agendaRoutes.post("/enc/backfill", async (c) => {
  const userId = c.var.userId;

  const dek = await getOrCreateDek(c.env.DB, c.env, userId);
  if (!dek) return c.json({ error: "encryption_disabled" }, 422); // no CONTENT_KEK: nothing to do

  const evBatch = await c.env.DB.prepare(
    "SELECT id, title, location FROM agenda_events WHERE user_id = ?1 AND enc = 0 LIMIT ?2",
  )
    .bind(userId, AGENDA_BACKFILL_BATCH)
    .all<{ id: string; title: string; location: string | null }>();

  let convertedEvents = 0;
  for (const row of evBatch.results) {
    const titleEnc = await encryptField(row.title, dek, "agenda_events", row.id, "title");
    const locationEnc = row.location
      ? await encryptField(row.location, dek, "agenda_events", row.id, "location")
      : null;
    const res = await c.env.DB.prepare(
      `UPDATE agenda_events SET title = '', title_enc = ?1, location = CASE WHEN location IS NULL THEN NULL ELSE '' END,
                                location_enc = ?2, enc = 1
       WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
    )
      .bind(titleEnc, locationEnc, row.id, userId)
      .run();
    if (res.meta.changes > 0) convertedEvents++;
  }

  // 'modify' exceptions that still carry the title INSIDE payload_json (pre-0022 format). 'cancel' never enters
  // here (it never had a title to move): it stays enc=0 forever, and that is the CORRECT state for it, not
  // "pending" (same pact as the write path above).
  const exBatch = await c.env.DB.prepare(
    "SELECT id, payload_json FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify' LIMIT ?2",
  )
    .bind(userId, AGENDA_BACKFILL_BATCH)
    .all<{ id: string; payload_json: string }>();

  let convertedExceptions = 0;
  for (const row of exBatch.results) {
    const parsed = safeParse(row.payload_json);
    let titleEnc: string | null = null;
    let locationEnc: string | null = null;
    let restPayload: Record<string, unknown> = parsed;
    if (typeof parsed.title === "string" || typeof parsed.location === "string") {
      const { title, location, ...rest } = parsed;
      if (typeof title === "string") titleEnc = await encryptField(title, dek, "agenda_exceptions", row.id, "title");
      if (typeof location === "string" && location.trim())
        locationEnc = await encryptField(location.trim(), dek, "agenda_exceptions", row.id, "location");
      restPayload = rest;
      if (location === null || location === "") restPayload.location = null;
    }
    // marks enc=1 even when there was no title to move (rare anomaly: 'modify' without a title): guarantees the
    // batch ADVANCES on each call instead of reprocessing the same rows forever.
    const res = await c.env.DB.prepare(
      `UPDATE agenda_exceptions SET payload_json = ?1, title_enc = ?2, location_enc = ?3, enc = 1
       WHERE id = ?4 AND user_id = ?5 AND enc = 0`,
    )
      .bind(JSON.stringify(restPayload), titleEnc, locationEnc, row.id, userId)
      .run();
    if (res.meta.changes > 0) convertedExceptions++;
  }

  const remainingEvents = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND enc = 0",
  )
    .bind(userId)
    .first<{ n: number }>();
  const remainingExceptions = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify'",
  )
    .bind(userId)
    .first<{ n: number }>();

  return c.json({
    converted: convertedEvents + convertedExceptions,
    remaining: (remainingEvents?.n ?? 0) + (remainingExceptions?.n ?? 0),
  });
});

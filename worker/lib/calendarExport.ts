// worker/lib/calendarExport.ts: the events of the owner's calendars in the outgoing ICS format. It serves the
// one-off download (POST /agenda/ics/export) and the subscription links (#75): both decrypt on the server with the
// owner's DEK and go out through the same `serializeIcs`.

import type { Env } from "../env";
import type { IcsExportEvent } from "../../shared/ics";
import { exceptionMovedTo, type RecurrenceException } from "../../shared/recurrence";
import { chunk } from "../../shared/chunk";
import { decryptField, getOrCreateDek } from "./contentCrypto";
import { toEvent, type EventRow } from "./agendaEvents";

interface ExceptionRow {
  id: string;
  series_id: string;
  original_date: string;
  action: string;
  payload_json: string;
  title_enc: string | null;
  location_enc: string | null;
  enc: number;
}

export interface ExportItem {
  id: string;
  source_id: string;
  ics: IcsExportEvent;
  /** The exceptions in the expansion format, to filter by period. */
  ruleExceptions: RecurrenceException[];
}

const safeParse = (s: string | null): Record<string, unknown> => {
  if (!s) return {};
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** Events of the owner's `sourceIds` calendars, decrypted. The caller has already checked access. */
export async function loadExportItems(env: Env, ownerId: string, sourceIds: string[]): Promise<ExportItem[]> {
  if (sourceIds.length === 0) return [];
  const dek = await getOrCreateDek(env.DB, env, ownerId);
  const rows: EventRow[] = [];
  const exceptions: ExceptionRow[] = [];
  for (const ids of chunk(sourceIds, 50)) {
    const list = JSON.stringify(ids);
    const [eventResult, exceptionResult] = await env.DB.batch<EventRow | ExceptionRow>([
      env.DB.prepare(
        "SELECT * FROM agenda_events WHERE user_id = ?1 AND source_id IN (SELECT value FROM json_each(?2)) ORDER BY date, start_time",
      ).bind(ownerId, list),
      env.DB.prepare(
        `SELECT ax.id, ax.series_id, ax.original_date, ax.action, ax.payload_json, ax.title_enc, ax.location_enc, ax.enc
         FROM agenda_exceptions ax
         WHERE ax.user_id = ?1 AND ax.series_id IN
           (SELECT id FROM agenda_events WHERE user_id = ?1 AND source_id IN (SELECT value FROM json_each(?2)))`,
      ).bind(ownerId, list),
    ]);
    rows.push(...(eventResult.results as EventRow[]));
    exceptions.push(...(exceptionResult.results as ExceptionRow[]));
  }
  const exBySeries = new Map<string, ExceptionRow[]>();
  for (const exception of exceptions)
    exBySeries.set(exception.series_id, [...(exBySeries.get(exception.series_id) ?? []), exception]);

  const out: ExportItem[] = [];
  for (const row of rows) {
    const event = await toEvent(dek, row);
    const seriesExceptions = exBySeries.get(event.id) ?? [];
    const exclusions = seriesExceptions
      .filter((exception) => exception.action === "cancel")
      .map((exception) => exception.original_date);
    const modifications = [] as NonNullable<IcsExportEvent["modifications"]>;
    for (const exception of seriesExceptions.filter((item) => item.action === "modify")) {
      const payload = safeParse(exception.payload_json);
      let title = typeof payload.title === "string" ? payload.title : event.title;
      if (exception.enc === 1 && exception.title_enc && dek)
        title = await decryptField(exception.title_enc, dek, "agenda_exceptions", exception.id, "title");
      let location =
        payload.location === null || typeof payload.location === "string" ? payload.location : event.location;
      if (exception.enc === 1 && exception.location_enc && dek)
        location = await decryptField(exception.location_enc, dek, "agenda_exceptions", exception.id, "location");
      const movedTo = exceptionMovedTo(payload);
      modifications.push({
        original_date: exception.original_date,
        ...(movedTo ? { date: movedTo } : {}),
        title,
        start_time:
          payload.start_time === null || typeof payload.start_time === "string" ? payload.start_time : event.start_time,
        end_time: payload.end_time === null || typeof payload.end_time === "string" ? payload.end_time : event.end_time,
        all_day: typeof payload.all_day === "boolean" ? payload.all_day : event.all_day,
        location,
      });
    }
    const savedUid = safeParse(row.payload_json).ics_uid;
    out.push({
      id: event.id,
      source_id: row.source_id,
      ruleExceptions: seriesExceptions.map((exception) => ({
        original_date: exception.original_date,
        action: exception.action as "cancel" | "modify",
        moved_to: exception.action === "modify" ? exceptionMovedTo(safeParse(exception.payload_json)) : null,
      })),
      ics: {
        uid: typeof savedUid === "string" && savedUid ? savedUid : `${event.id}@eutimea`,
        title: event.title,
        location: event.location,
        date: event.date,
        start_time: event.start_time,
        end_time: event.end_time,
        all_day: event.all_day,
        recurrence: event.recurrence as IcsExportEvent["recurrence"],
        exclusions,
        modifications,
        // the reminder travels as a VALARM: it leaves here, reaches Google/Apple, and comes back on import
        remind_days: event.remind_days,
        // the time zone the time was written in: without it the file goes out as floating time and the appointment
        // changes time in the calendar of someone opening it on the other side of the world
        time_zone: event.time_zone,
      },
    });
  }
  return out;
}

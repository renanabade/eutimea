import {
  agendaSyncOperationSchema,
  type AgendaExceptionDocument,
  type AgendaLocalChange,
  type AgendaSourceDocument,
  type AgendaSyncDocument,
  type AgendaSyncResource,
} from "../../../../shared/agenda/sync";
import { addIsoDays } from "../../../../shared/eventTime";
import { sourceKey } from "../../../../shared/keys";
import {
  exceptionMovedTo,
  expandSeries,
  type Recurrence,
  type RecurrenceException,
} from "../../../../shared/recurrence";
import type { AgendaEvent, AgendaOccurrence } from "../../../../shared/types";
import { convertWallTime } from "../../../../shared/zonedTime";

export type { AgendaLocalChange } from "../../../../shared/agenda/sync";
export const agendaResourceKey = (resource: AgendaSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: AgendaLocalChange): AgendaSyncResource =>
  change.type.startsWith("source.") ? "source" : change.type.startsWith("exception.") ? "exception" : "event";
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
type LiveAgendaSource = AgendaSyncDocument & { resource: "source"; deleted: false; data: AgendaSourceDocument };
type LiveAgendaEvent = AgendaSyncDocument & { resource: "event"; deleted: false; data: AgendaEvent };
type LiveAgendaException = AgendaSyncDocument & {
  resource: "exception";
  deleted: false;
  data: AgendaExceptionDocument;
};
const isSource = (doc: AgendaSyncDocument | undefined): doc is LiveAgendaSource =>
  !!doc && doc.resource === "source" && !doc.deleted;
const isEvent = (doc: AgendaSyncDocument | undefined): doc is LiveAgendaEvent =>
  !!doc && doc.resource === "event" && !doc.deleted;
const isException = (doc: AgendaSyncDocument | undefined): doc is LiveAgendaException =>
  !!doc && doc.resource === "exception" && !doc.deleted;

export function applyAgendaLocalChange(
  documents: AgendaSyncDocument[],
  input: AgendaLocalChange,
  actorId?: string,
): AgendaSyncDocument[] {
  if (input.type === "event.create" && input.data.source_id !== input.source_id) fail("invalid_sync_operation");
  agendaSyncOperationSchema.parse({
    ...input,
    operation_id: "00000000-0000-4000-8000-000000000000",
    base_version: input.type === "event.create" || input.type === "exception.upsert" ? null : 1,
  });
  const state = new Map(documents.map((doc) => [agendaResourceKey(doc.resource, doc.id), doc]));
  const resource = resourceOf(input),
    key = agendaResourceKey(resource, input.id),
    current = state.get(key);
  const source = state.get(agendaResourceKey("source", input.source_id));
  if (!isSource(source)) fail("not_found");
  const sourceDoc = source as LiveAgendaSource;
  if (sourceDoc.data.type !== "calendar") fail("not_found");
  const version = current?.version ?? 0;

  if (input.type === "source.update") {
    if (!isSource(current)) fail("not_found");
    state.set(key, {
      ...sourceDoc,
      version,
      data: { ...sourceDoc.data, ...input.data, type: "calendar", config_version: sourceDoc.data.config_version + 1 },
    } as AgendaSyncDocument);
  } else if (input.type === "event.create") {
    if (current && !current.deleted) fail("resource_id_unavailable");
    const birthday = input.data.event_kind === "birthday";
    const data: AgendaEvent = {
      id: input.id,
      user_id: sourceDoc.data.user_id,
      source_id: input.source_id,
      series_id: input.id,
      title: input.data.title,
      location: input.data.location?.trim() || null,
      task_source_id: input.data.task_source_id ?? null,
      event_kind: birthday ? "birthday" : "event",
      birth_year: birthday ? (input.data.birth_year ?? null) : null,
      assignee_id: input.data.assignee_id ?? null,
      date: input.data.date,
      start_time: birthday ? null : (input.data.start_time ?? null),
      end_time: birthday ? null : (input.data.end_time ?? null),
      time_zone: birthday || input.data.all_day ? null : (input.data.time_zone ?? null),
      all_day: birthday || input.data.all_day === true,
      tone: birthday ? null : (input.data.tone ?? null),
      recurrence: birthday ? { freq: "yearly" } : (input.data.recurrence ?? null),
      remind_days: input.data.remind_days ?? null,
    };
    state.set(key, { resource: "event", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "event.update") {
    if (!isEvent(current)) fail("not_found");
    const event = current as LiveAgendaEvent;
    const birthday = event.data.event_kind === "birthday";
    const data = { ...event.data, ...input.data } as AgendaEvent;
    if (birthday)
      Object.assign(data, {
        all_day: true,
        start_time: null,
        end_time: null,
        time_zone: null,
        tone: null,
        recurrence: { freq: "yearly" },
      });
    state.set(key, { ...event, version, data } as AgendaSyncDocument);
  } else if (input.type === "event.delete") {
    if (!isEvent(current)) fail("not_found");
    state.set(key, { resource: "event", id: input.id, source_id: input.source_id, version, deleted: true, data: null });
    for (const doc of state.values())
      if (doc.resource === "exception" && !doc.deleted && doc.data.series_id === input.id)
        state.set(agendaResourceKey("exception", doc.id), {
          resource: "exception",
          id: doc.id,
          source_id: doc.source_id,
          version: doc.version,
          deleted: true,
          data: null,
        });
  } else if (input.type === "recurrence.stop") {
    if (!isEvent(current)) fail("not_found");
    const event = current as LiveAgendaEvent;
    if (!event.data.recurrence) fail("not_found");
    const recurrence = event.data.recurrence as NonNullable<AgendaEvent["recurrence"]>;
    const until = addIsoDays(input.data.from_date, -1);
    if (until < event.data.date)
      state.set(key, {
        resource: "event",
        id: input.id,
        source_id: input.source_id,
        version,
        deleted: true,
        data: null,
      });
    else
      state.set(key, {
        ...event,
        version,
        data: {
          ...event.data,
          recurrence: {
            ...recurrence,
            until: typeof recurrence.until === "string" && recurrence.until < until ? recurrence.until : until,
          },
        },
      } as AgendaSyncDocument);
  } else if (input.type === "exception.upsert") {
    const series = state.get(agendaResourceKey("event", input.data.series_id));
    if (!isEvent(series) || (series as LiveAgendaEvent).source_id !== input.source_id) fail("not_found");
    state.set(key, {
      resource: "exception",
      id: input.id,
      source_id: input.source_id,
      version,
      deleted: false,
      data: {
        id: input.id,
        user_id: sourceDoc.data.user_id,
        source_id: input.source_id,
        series_id: input.data.series_id,
        original_date: input.data.original_date,
        action: input.data.action,
        payload: input.data.payload ?? {},
      },
    });
  } else {
    if (!isException(current)) fail("not_found");
    state.set(key, {
      resource: "exception",
      id: input.id,
      source_id: input.source_id,
      version,
      deleted: true,
      data: null,
    });
  }
  void actorId;
  return [...state.values()];
}

export function agendaOccurrences(
  documents: AgendaSyncDocument[],
  from: string,
  to: string,
  viewerTimeZone?: string | null,
): AgendaOccurrence[] {
  const exceptions = documents.filter(
    (doc): doc is Extract<AgendaSyncDocument, { resource: "exception"; deleted: false }> =>
      doc.resource === "exception" && !doc.deleted,
  );
  const bySeries = new Map<string, typeof exceptions>();
  for (const exception of exceptions)
    bySeries.set(exception.data.series_id, [...(bySeries.get(exception.data.series_id) ?? []), exception]);
  const occurrences: AgendaOccurrence[] = [];
  for (const doc of documents) {
    if (doc.resource !== "event" || doc.deleted) continue;
    const event = doc.data,
      seriesExceptions = bySeries.get(event.series_id) ?? [];
    const rules: RecurrenceException[] = seriesExceptions.map((entry) => ({
      original_date: entry.data.original_date,
      action: entry.data.action,
      moved_to: entry.data.action === "modify" ? exceptionMovedTo(entry.data.payload) : null,
    }));
    const expanded = expandSeries(event.date, event.recurrence as Recurrence | null, from, to, rules);
    const overrides = new Map(
      seriesExceptions
        .filter((entry) => entry.data.action === "modify")
        .map((entry) => [entry.data.original_date, entry.data.payload]),
    );
    for (const occurrence of expanded) {
      const override = occurrence.modified ? (overrides.get(occurrence.original_date) ?? {}) : {};
      const startTime = override.start_time !== undefined ? (override.start_time as string | null) : event.start_time;
      const endTime = override.end_time !== undefined ? (override.end_time as string | null) : event.end_time;
      const allDay = typeof override.all_day === "boolean" ? override.all_day : event.all_day;
      const viewerStart =
        !allDay && startTime && event.time_zone && viewerTimeZone
          ? convertWallTime(occurrence.date, startTime, event.time_zone, viewerTimeZone)
          : null;
      const viewerEnd =
        !allDay && endTime && event.time_zone && viewerTimeZone
          ? convertWallTime(occurrence.date, endTime, event.time_zone, viewerTimeZone)
          : null;
      const viewerDate = viewerStart?.date ?? occurrence.date;
      if (viewerDate < from || viewerDate > to) continue;
      const shifted = !!viewerStart && (viewerStart.date !== occurrence.date || viewerStart.time !== startTime);
      occurrences.push({
        event_id: event.id,
        series_id: event.series_id,
        source_id: event.source_id,
        date: occurrence.date,
        ...(occurrence.original_date !== occurrence.date ? { original_date: occurrence.original_date } : {}),
        title: typeof override.title === "string" ? override.title : event.title,
        location: override.location !== undefined ? (override.location as string | null) : event.location,
        task_source_id: event.task_source_id,
        event_kind: event.event_kind,
        birth_year: event.birth_year,
        assignee_id: event.assignee_id,
        start_time: startTime,
        end_time: endTime,
        time_zone: event.time_zone ?? null,
        ...(shifted
          ? { viewer_date: viewerDate, viewer_start_time: viewerStart!.time, viewer_end_time: viewerEnd?.time ?? null }
          : {}),
        all_day: allDay,
        tone: override.tone !== undefined ? (override.tone as string | null) : event.tone,
        modified: occurrence.modified,
        source_key: sourceKey(event.source_id, occurrence.original_date, event.id),
        recurrence: event.recurrence,
        remind_days: event.remind_days,
      });
    }
  }
  return occurrences.sort(
    (a, b) =>
      (a.viewer_date ?? a.date).localeCompare(b.viewer_date ?? b.date) ||
      (a.viewer_start_time ?? a.start_time ?? "").localeCompare(b.viewer_start_time ?? b.start_time ?? ""),
  );
}

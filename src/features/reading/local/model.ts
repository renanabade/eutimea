import {
  readingSyncOperationSchema,
  type ReadingLocalChange,
  type ReadingSyncDocument,
  type ReadingSyncResource,
} from "../../../../shared/reading/sync";
import { parseKey } from "../../../../shared/keys";
import type { SourceItem } from "../../../../shared/types";
import type { SourceWithItems } from "../../../lib/sources";

export type { ReadingLocalChange } from "../../../../shared/reading/sync";
export const readingResourceKey = (resource: ReadingSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: ReadingLocalChange) => change.type.split(".")[0] as ReadingSyncResource;
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
function assertIdentity(sourceId: string, key: string) {
  try {
    const parsed = parseKey(key);
    if (parsed.sourceId !== sourceId || parsed.occurrenceKey !== parsed.itemKey) throw new Error();
  } catch {
    fail("invalid_completion_key");
  }
}
export function applyReadingLocalChange(
  documents: ReadingSyncDocument[],
  input: ReadingLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): ReadingSyncDocument[] {
  if (validate)
    readingSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version:
        input.type === "item.create" || input.type === "track.create" || input.type === "daily.set" ? null : 1,
    });
  const state = new Map(documents.map((doc) => [readingResourceKey(doc.resource, doc.id), doc]));
  const resource = resourceOf(input),
    key = readingResourceKey(resource, input.id),
    current = state.get(key);
  const source = state.get(readingResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || source.data.type !== "reading_list")
    fail("not_found");
  const sourceDoc = source as Extract<ReadingSyncDocument, { resource: "source"; deleted: false }>;
  if (input.type === "completion.set" || input.type === "flag.set")
    assertIdentity(input.source_id, input.data.source_key);
  if ((input.type === "item.create" || input.type === "track.create") && current && !current.deleted)
    fail("resource_id_unavailable");
  if (
    input.type !== "item.create" &&
    input.type !== "track.create" &&
    input.type !== "completion.set" &&
    input.type !== "flag.set" &&
    input.type !== "daily.set" &&
    (!current || current.deleted)
  )
    fail("not_found");
  const version = current?.version ?? 0;
  if (input.type === "source.update") {
    if (!current || current.deleted || current.resource !== "source") fail("not_found");
    const existing = current as Extract<ReadingSyncDocument, { resource: "source"; deleted: false }>;
    const data: typeof existing.data = { ...existing.data, ...input.data, type: "reading_list" };
    state.set(key, {
      resource: "source",
      id: existing.id,
      source_id: existing.source_id,
      version: existing.version,
      deleted: false,
      data,
    });
  } else if (input.type === "item.create") {
    const owner = sourceDoc.data.user_id;
    const items = [...state.values()].filter(
      (doc): doc is Extract<ReadingSyncDocument, { resource: "item"; deleted: false }> =>
        doc.resource === "item" && !doc.deleted && doc.source_id === input.source_id,
    );
    const data: SourceItem = {
      id: input.id,
      source_id: input.source_id,
      user_id: owner,
      kind: input.data.kind ?? "book",
      title: input.data.title,
      payload: input.data.payload ?? {},
      position: items.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1,
      hidden: false,
      created_by: actorId ?? owner,
      assignee_id: input.data.assignee_id ?? null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    if (!current || current.deleted || current.resource !== "item") fail("not_found");
    const existing = current as Extract<ReadingSyncDocument, { resource: "item"; deleted: false }>;
    const data: SourceItem = { ...existing.data, ...input.data };
    state.set(key, {
      resource: "item",
      id: existing.id,
      source_id: existing.source_id,
      version: existing.version,
      deleted: false,
      data,
    });
  } else if (input.type === "item.delete") {
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: true, data: null });
  } else if (input.type === "track.create") {
    const item = state.get(readingResourceKey("item", input.data.item_id));
    if (!item || item.deleted || item.resource !== "item" || item.source_id !== input.source_id) fail("not_found");
    const owner = actorId ?? sourceDoc.data.user_id;
    state.set(key, {
      resource: "track",
      id: input.id,
      source_id: input.source_id,
      version,
      deleted: false,
      data: {
        id: input.id,
        user_id: owner,
        source_id: input.source_id,
        item_id: input.data.item_id,
        status: input.data.status,
        progress_page: input.data.page ?? null,
        progress_percent: input.data.percent ?? null,
        started_at: at,
        finished_at: null,
        created_at: at,
        updated_at: at,
      },
    });
  } else if (input.type === "track.update") {
    if (!current || current.deleted || current.resource !== "track" || current.data.status === "finished")
      fail("not_found");
    const existing = current as Extract<ReadingSyncDocument, { resource: "track"; deleted: false }>;
    const data = {
      ...existing.data,
      status: input.data.finish ? ("finished" as const) : (input.data.status ?? existing.data.status),
      progress_page: input.data.page === undefined ? existing.data.progress_page : input.data.page,
      progress_percent: input.data.percent === undefined ? existing.data.progress_percent : input.data.percent,
      finished_at: input.data.finish ? at : existing.data.finished_at,
      updated_at: at,
    };
    state.set(key, { ...existing, data });
  } else if (input.type === "daily.set") {
    if (input.id !== `${input.data.track_id}|${input.data.local_date}`) fail("not_found");
    const track = state.get(readingResourceKey("track", input.data.track_id));
    if (!track || track.deleted || track.resource !== "track" || track.source_id !== input.source_id) fail("not_found");
    const existingTrack = track as Extract<ReadingSyncDocument, { resource: "track"; deleted: false }>;
    const existingDaily = current && !current.deleted && current.resource === "daily" ? current.data : null;
    const page =
      input.data.page === undefined ? (existingDaily?.page ?? existingTrack.data.progress_page) : input.data.page;
    const percent =
      input.data.percent === undefined
        ? (existingDaily?.percent ?? existingTrack.data.progress_percent)
        : input.data.percent;
    state.set(readingResourceKey("track", input.data.track_id), {
      ...existingTrack,
      data: { ...existingTrack.data, progress_page: page, progress_percent: percent, updated_at: at },
    });
    state.set(key, {
      resource: "daily",
      id: input.id,
      source_id: input.source_id,
      version,
      deleted: false,
      data: {
        track_id: input.data.track_id,
        user_id: actorId ?? sourceDoc.data.user_id,
        local_date: input.data.local_date,
        page,
        percent,
        created_at: existingDaily?.created_at ?? at,
        updated_at: at,
      },
    });
  } else if (input.type === "completion.set") {
    if (input.data.done)
      state.set(key, {
        resource: "completion",
        id: input.id,
        source_id: input.source_id,
        version,
        deleted: false,
        data: {
          source_key: input.data.source_key,
          source_id: input.source_id,
          done: true,
          completed_at: at,
          updated_at: at,
          user_id: actorId ?? sourceDoc.data.user_id,
        },
      });
    else
      state.set(key, {
        resource: "completion",
        id: input.id,
        source_id: input.source_id,
        version,
        deleted: true,
        data: null,
      });
  } else if (input.data.value === null)
    state.set(key, { resource: "flag", id: input.id, source_id: input.source_id, version, deleted: true, data: null });
  else
    state.set(key, {
      resource: "flag",
      id: input.id,
      source_id: input.source_id,
      version,
      deleted: false,
      data: {
        source_key: input.data.source_key,
        source_id: input.source_id,
        flag: "highlight",
        value: input.data.value,
        updated_at: at,
        user_id: actorId ?? sourceDoc.data.user_id,
      },
    });
  return [...state.values()];
}
export function readingSources(documents: ReadingSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents)
    if (doc.resource === "item" && !doc.deleted)
      (items.get(doc.source_id) ?? (items.set(doc.source_id, []), items.get(doc.source_id)!)).push(doc.data);
  return documents
    .filter(
      (doc): doc is Extract<ReadingSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted && doc.data.type === "reading_list",
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }))
    .sort((a, b) => a.position - b.position);
}
export function readingDoneKeys(documents: ReadingSyncDocument[], prefix = "") {
  return new Set(
    documents
      .filter((doc) => doc.resource === "completion" && !doc.deleted && (prefix === "" || doc.id.startsWith(prefix)))
      .map((doc) => doc.id),
  );
}
export function readingFlags(documents: ReadingSyncDocument[], sourceId: string) {
  const result = new Map<string, Map<string, string | null>>();
  for (const doc of documents)
    if (doc.resource === "flag" && !doc.deleted && (sourceId === "" || doc.source_id === sourceId))
      result.set(doc.id, new Map([["highlight", doc.data.value]]));
  return result;
}
export function readingTracks(documents: ReadingSyncDocument[], sourceId: string, localDate: string) {
  const daily = documents.filter(
    (doc): doc is Extract<ReadingSyncDocument, { resource: "daily"; deleted: false }> =>
      doc.resource === "daily" && !doc.deleted && (sourceId === "" || doc.source_id === sourceId),
  );
  return documents
    .filter(
      (doc): doc is Extract<ReadingSyncDocument, { resource: "track"; deleted: false }> =>
        doc.resource === "track" && !doc.deleted && (sourceId === "" || doc.source_id === sourceId),
    )
    .map((doc) => ({
      ...doc.data,
      today: daily.some((entry) => entry.data.track_id === doc.id && entry.data.local_date === localDate),
      daily_entries: daily.filter((entry) => entry.data.track_id === doc.id).length,
    }))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}
export function overlayReadingCompletions<T>(remote: Map<string, T>, local: Map<string, T>, sourceIds: Set<string>) {
  const result = new Map<string, T>();
  for (const [key, value] of remote) {
    try {
      if (sourceIds.has(parseKey(key).sourceId)) continue;
    } catch {
      /* legacy */
    }
    result.set(key, value);
  }
  for (const entry of local) result.set(...entry);
  return result;
}

import {
  listSyncOperationSchema,
  type ListLocalChange,
  type ListSyncDocument,
  type ListSyncResource,
} from "../../../../shared/list/sync";
import type { SourceItem } from "../../../../shared/types";
import { inScope, parseKey } from "../../../../shared/keys";
import type { SourceWithItems } from "../../../lib/sources";

export type { ListLocalChange } from "../../../../shared/list/sync";
export const listResourceKey = (resource: ListSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: ListLocalChange) => change.type.split(".")[0] as ListSyncResource;
const DATE_OCCURRENCE = /^\d{4}-\d{2}-\d{2}$/;

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function assertListKey(sourceId: string, key: string) {
  let parsed;
  try {
    parsed = parseKey(key);
  } catch {
    fail("invalid_completion_key");
  }
  if (parsed.sourceId !== sourceId || !DATE_OCCURRENCE.test(parsed.occurrenceKey) || !parsed.itemKey)
    fail("invalid_completion_key");
}

export function applyListLocalChange(
  documents: ListSyncDocument[],
  input: ListLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): ListSyncDocument[] {
  if (validate) {
    listSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  }
  const resource = resourceOf(input);
  const key = listResourceKey(resource, input.id);
  const state = new Map(documents.map((doc) => [listResourceKey(doc.resource, doc.id), doc]));
  const current = state.get(key);
  const source = state.get(listResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || source.data.type !== "list") fail("not_found");
  if (input.type === "completion.set") assertListKey(input.source_id, input.data.source_key);
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (input.type !== "item.create" && input.type !== "completion.set" && (!current || current.deleted))
    fail("not_found");
  const version = current?.version ?? 0;

  if (input.type === "source.update") {
    if (!current || current.deleted || current.resource !== "source") fail("not_found");
    state.set(key, { ...current, data: { ...current.data, ...input.data, type: "list" } });
  } else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<ListSyncDocument, { resource: "item"; deleted: false }> =>
        doc.resource === "item" && !doc.deleted && doc.source_id === input.source_id,
    );
    const position = items.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1;
    const data: SourceItem = {
      id: input.id,
      source_id: input.source_id,
      user_id: source.data.user_id,
      kind: input.data.kind ?? null,
      title: input.data.title,
      payload: input.data.payload ?? {},
      position,
      hidden: false,
      created_by: source.data.user_id,
      assignee_id: input.data.assignee_id ?? null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    if (!current || current.deleted || current.resource !== "item") fail("not_found");
    state.set(key, {
      ...current,
      data: {
        ...current.data,
        ...input.data,
        payload: input.data.payload === undefined ? current.data.payload : input.data.payload,
      },
    });
  } else if (input.type === "item.delete") {
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: true, data: null });
  } else if (input.data.done) {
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
        user_id: actorId ?? source.data.user_id,
      },
    });
  } else {
    state.set(key, {
      resource: "completion",
      id: input.id,
      source_id: input.source_id,
      version,
      deleted: true,
      data: null,
    });
  }
  return [...state.values()];
}

export function listSources(documents: ListSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents) {
    if (doc.resource !== "item" || doc.deleted) continue;
    const list = items.get(doc.source_id) ?? [];
    list.push(doc.data);
    items.set(doc.source_id, list);
  }
  return documents
    .filter(
      (doc): doc is Extract<ListSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted && doc.data.type === "list",
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }))
    .sort((a, b) => a.position - b.position);
}

export function listDoneKeys(documents: ListSyncDocument[], prefix = ""): Set<string> {
  return new Set(
    documents
      .filter(
        (doc): doc is Extract<ListSyncDocument, { resource: "completion"; deleted: false }> =>
          doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix),
      )
      .map((doc) => doc.id),
  );
}

export function overlayListCompletions<T>(remote: Map<string, T>, local: Map<string, T>, listSourceIds: Set<string>) {
  const result = new Map<string, T>();
  for (const [key, value] of remote) {
    try {
      if (listSourceIds.has(parseKey(key).sourceId)) continue;
    } catch {
      /* conserva chaves legadas */
    }
    result.set(key, value);
  }
  for (const entry of local) result.set(...entry);
  return result;
}

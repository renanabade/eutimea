import {
  cycleSyncOperationSchema,
  type CycleLocalChange,
  type CycleSyncDocument,
  type CycleSyncResource,
} from "../../../../shared/cycle/sync";
import { inScope, parseKey } from "../../../../shared/keys";
import type { SourceItem } from "../../../../shared/types";
import type { SourceWithItems } from "../../../lib/sources";
export type { CycleLocalChange } from "../../../../shared/cycle/sync";
export const cycleResourceKey = (resource: CycleSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: CycleLocalChange) => change.type.split(".")[0] as CycleSyncResource;
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
function assertCycleKey(sourceId: string, key: string) {
  try {
    const parsed = parseKey(key);
    if (parsed.sourceId !== sourceId || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey) || !parsed.itemKey)
      throw new Error();
  } catch {
    fail("invalid_completion_key");
  }
}
export function applyCycleLocalChange(
  documents: CycleSyncDocument[],
  input: CycleLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): CycleSyncDocument[] {
  if (validate)
    cycleSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  const state = new Map(documents.map((doc) => [cycleResourceKey(doc.resource, doc.id), doc])),
    resource = resourceOf(input),
    key = cycleResourceKey(resource, input.id),
    current = state.get(key),
    source = state.get(cycleResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || source.data.type !== "cycle") fail("not_found");
  if (input.type === "completion.set") assertCycleKey(input.source_id, input.data.source_key);
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (input.type !== "item.create" && input.type !== "completion.set" && (!current || current.deleted))
    fail("not_found");
  const sourceDoc = source as Extract<CycleSyncDocument, { resource: "source"; deleted: false }>,
    version = current?.version ?? 0;
  if (input.type === "source.update")
    state.set(key, {
      resource: "source",
      id: sourceDoc.id,
      source_id: sourceDoc.source_id,
      version,
      deleted: false,
      data: { ...sourceDoc.data, ...input.data, type: "cycle" },
    });
  else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<CycleSyncDocument, { resource: "item"; deleted: false }> =>
        doc.resource === "item" && !doc.deleted && doc.source_id === input.source_id,
    );
    const data: SourceItem = {
      id: input.id,
      source_id: input.source_id,
      user_id: sourceDoc.data.user_id,
      kind: input.data.kind ?? "item",
      title: input.data.title,
      payload: input.data.payload ?? {},
      position: items.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1,
      hidden: false,
      created_by: actorId ?? sourceDoc.data.user_id,
      assignee_id: input.data.assignee_id ?? null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    const existing = current as Extract<CycleSyncDocument, { resource: "item"; deleted: false }>;
    state.set(key, {
      ...existing,
      version,
      data: {
        ...existing.data,
        ...input.data,
        payload: input.data.payload === undefined ? existing.data.payload : input.data.payload,
      },
    });
  } else if (input.type === "item.delete")
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: true, data: null });
  else if (input.data.done)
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
  return [...state.values()];
}
export function cycleSources(documents: CycleSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents)
    if (doc.resource === "item" && !doc.deleted)
      (items.get(doc.source_id) ?? (items.set(doc.source_id, []), items.get(doc.source_id)!)).push(doc.data);
  return documents
    .filter(
      (doc): doc is Extract<CycleSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted && doc.data.type === "cycle",
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }));
}
export function cycleDoneKeys(documents: CycleSyncDocument[], prefix = "") {
  return new Set(
    documents
      .filter((doc) => doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix))
      .map((doc) => doc.id),
  );
}
export function cycleAuthors(documents: CycleSyncDocument[], prefix = "") {
  return Object.fromEntries(
    documents
      .filter(
        (doc): doc is Extract<CycleSyncDocument, { resource: "completion"; deleted: false }> =>
          doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix),
      )
      .map((doc) => [doc.id, doc.data.user_id]),
  );
}
export function overlayCycleCompletions<T>(remote: Map<string, T>, local: Map<string, T>, sourceIds: Set<string>) {
  const result = new Map<string, T>();
  for (const [key, value] of remote) {
    try {
      if (sourceIds.has(parseKey(key).sourceId)) continue;
    } catch {}
    result.set(key, value);
  }
  for (const entry of local) result.set(...entry);
  return result;
}

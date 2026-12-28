import {
  rhythmSyncOperationSchema,
  type RhythmLocalChange,
  type RhythmSyncDocument,
  type RhythmSyncResource,
} from "../../../../shared/rhythm/sync";
import { inScope, parseKey } from "../../../../shared/keys";
import type { SourceItem } from "../../../../shared/types";
import type { SourceWithItems } from "../../../lib/sources";
export type { RhythmLocalChange } from "../../../../shared/rhythm/sync";
export const rhythmResourceKey = (resource: RhythmSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: RhythmLocalChange) => change.type.split(".")[0] as RhythmSyncResource;
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
function assertRhythmKey(sourceId: string, key: string) {
  try {
    const parsed = parseKey(key);
    if (
      parsed.sourceId !== sourceId ||
      !parsed.occurrenceKey.match(/^week-\d{4}-\d{2}-\d{2}-dow-[0-6]$/) ||
      !parsed.itemKey
    )
      throw new Error();
  } catch {
    fail("invalid_completion_key");
  }
}
export function applyRhythmLocalChange(
  documents: RhythmSyncDocument[],
  input: RhythmLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): RhythmSyncDocument[] {
  if (validate)
    rhythmSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  const state = new Map(documents.map((doc) => [rhythmResourceKey(doc.resource, doc.id), doc])),
    resource = resourceOf(input),
    key = rhythmResourceKey(resource, input.id),
    current = state.get(key),
    source = state.get(rhythmResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || source.data.type !== "rhythm") fail("not_found");
  if (input.type === "completion.set") assertRhythmKey(input.source_id, input.data.source_key);
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (input.type !== "item.create" && input.type !== "completion.set" && (!current || current.deleted))
    fail("not_found");
  const sourceDoc = source as Extract<RhythmSyncDocument, { resource: "source"; deleted: false }>,
    version = current?.version ?? 0;
  if (input.type === "source.update") {
    const existing = current as Extract<RhythmSyncDocument, { resource: "source"; deleted: false }>;
    state.set(key, {
      resource: "source",
      id: existing.id,
      source_id: existing.source_id,
      version: existing.version,
      deleted: false,
      data: { ...existing.data, ...input.data, type: "rhythm" },
    });
  } else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<RhythmSyncDocument, { resource: "item"; deleted: false }> =>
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
      assignee_id: null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    const existing = current as Extract<RhythmSyncDocument, { resource: "item"; deleted: false }>;
    state.set(key, {
      resource: "item",
      id: existing.id,
      source_id: existing.source_id,
      version: existing.version,
      deleted: false,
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
export function rhythmSources(documents: RhythmSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents)
    if (doc.resource === "item" && !doc.deleted)
      (items.get(doc.source_id) ?? (items.set(doc.source_id, []), items.get(doc.source_id)!)).push(doc.data);
  return documents
    .filter(
      (doc): doc is Extract<RhythmSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted && doc.data.type === "rhythm",
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }));
}
export function rhythmDoneKeys(documents: RhythmSyncDocument[], prefix = "") {
  return new Set(
    documents
      .filter((doc) => doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix))
      .map((doc) => doc.id),
  );
}
export function rhythmAuthors(documents: RhythmSyncDocument[], prefix = "") {
  return Object.fromEntries(
    documents
      .filter(
        (doc): doc is Extract<RhythmSyncDocument, { resource: "completion"; deleted: false }> =>
          doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix),
      )
      .map((doc) => [doc.id, doc.data.user_id]),
  );
}
export function overlayRhythmCompletions<T>(remote: Map<string, T>, local: Map<string, T>, sourceIds: Set<string>) {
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

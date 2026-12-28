import {
  workoutSyncOperationSchema,
  type WorkoutLocalChange,
  type WorkoutSyncDocument,
  type WorkoutSyncResource,
} from "../../../../shared/workout/sync";
import { inScope, parseKey } from "../../../../shared/keys";
import type { SourceItem } from "../../../../shared/types";
import type { SourceWithItems } from "../../../lib/sources";
export type { WorkoutLocalChange } from "../../../../shared/workout/sync";
export const workoutResourceKey = (resource: WorkoutSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: WorkoutLocalChange) => change.type.split(".")[0] as WorkoutSyncResource;
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
function assertDateKey(sourceId: string, key: string) {
  try {
    const parsed = parseKey(key);
    if (parsed.sourceId !== sourceId || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey) || !parsed.itemKey)
      throw new Error();
  } catch {
    fail("invalid_completion_key");
  }
}
export function applyWorkoutLocalChange(
  documents: WorkoutSyncDocument[],
  input: WorkoutLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): WorkoutSyncDocument[] {
  if (validate)
    workoutSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  const state = new Map(documents.map((doc) => [workoutResourceKey(doc.resource, doc.id), doc])),
    resource = resourceOf(input),
    key = workoutResourceKey(resource, input.id),
    current = state.get(key),
    source = state.get(workoutResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || source.data.type !== "workout") fail("not_found");
  if ((input.type === "completion.set" || input.type === "flag.set") && input.data.source_key)
    assertDateKey(input.source_id, input.data.source_key);
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (
    input.type !== "item.create" &&
    input.type !== "completion.set" &&
    input.type !== "flag.set" &&
    (!current || current.deleted)
  )
    fail("not_found");
  const sourceDoc = source as Extract<WorkoutSyncDocument, { resource: "source"; deleted: false }>,
    version = current?.version ?? 0;
  if (input.type === "source.update")
    state.set(key, { ...sourceDoc, version, data: { ...sourceDoc.data, ...input.data, type: "workout" } });
  else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<WorkoutSyncDocument, { resource: "item"; deleted: false }> =>
        doc.resource === "item" && !doc.deleted && doc.source_id === input.source_id,
    );
    const data: SourceItem = {
      id: input.id,
      source_id: input.source_id,
      user_id: sourceDoc.data.user_id,
      kind: input.data.kind ?? "workout",
      title: input.data.title,
      payload: input.data.payload ?? {},
      position: items.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1,
      hidden: false,
      created_by: actorId ?? sourceDoc.data.user_id,
      assignee_id: null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    const existing = current as Extract<WorkoutSyncDocument, { resource: "item"; deleted: false }>;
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
  else if (input.type === "completion.set")
    state.set(
      key,
      input.data.done
        ? {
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
          }
        : { resource: "completion", id: input.id, source_id: input.source_id, version, deleted: true, data: null },
    );
  else if (input.data.value === null || input.data.value === undefined)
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
        flag: input.data.flag,
        value: input.data.value,
        updated_at: at,
        user_id: actorId ?? sourceDoc.data.user_id,
      },
    });
  return [...state.values()];
}
export function workoutSources(documents: WorkoutSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents)
    if (doc.resource === "item" && !doc.deleted)
      (items.get(doc.source_id) ?? (items.set(doc.source_id, []), items.get(doc.source_id)!)).push(doc.data);
  return documents
    .filter(
      (doc): doc is Extract<WorkoutSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted && doc.data.type === "workout",
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }));
}
export function workoutDoneKeys(documents: WorkoutSyncDocument[], prefix = "") {
  return new Set(
    documents
      .filter((doc) => doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix))
      .map((doc) => doc.id),
  );
}
export function workoutAuthors(documents: WorkoutSyncDocument[], prefix = "") {
  return Object.fromEntries(
    documents
      .filter(
        (doc): doc is Extract<WorkoutSyncDocument, { resource: "completion"; deleted: false }> =>
          doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix),
      )
      .map((doc) => [doc.id, doc.data.user_id]),
  );
}
export function workoutFlags(documents: WorkoutSyncDocument[], sourceId: string) {
  const result = new Map<string, Map<string, string | null>>();
  for (const doc of documents)
    if (doc.resource === "flag" && !doc.deleted && doc.source_id === sourceId) {
      const inner = result.get(doc.data.source_key) ?? new Map<string, string | null>();
      inner.set(doc.data.flag, doc.data.value);
      result.set(doc.data.source_key, inner);
    }
  return result;
}
export function overlayWorkoutCompletions<T>(remote: Map<string, T>, local: Map<string, T>, sourceIds: Set<string>) {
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

import { inScope, parseKey } from "../../../../shared/keys";
import {
  academicSyncOperationSchema,
  type AcademicLocalChange,
  type AcademicSyncDocument,
  type AcademicSyncResource,
} from "../../../../shared/academic/sync";
import { mutatePlannerConfig } from "../../../../shared/plannerConfig";
import { mutateTimetableConfig } from "../../../../shared/timetableConfig";
import type { SourceItem } from "../../../../shared/types";
import type { SourceWithItems } from "../../../lib/sources";

export type { AcademicLocalChange } from "../../../../shared/academic/sync";
export const academicResourceKey = (resource: AcademicSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: AcademicLocalChange): AcademicSyncResource =>
  change.type.startsWith("source.") || change.type.endsWith(".config")
    ? "source"
    : (change.type.split(".")[0] as AcademicSyncResource);
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};

function assertCompletionKey(sourceId: string, key: string) {
  try {
    const parsed = parseKey(key);
    if (parsed.sourceId !== sourceId || !parsed.itemKey) throw new Error();
  } catch {
    fail("invalid_completion_key");
  }
}

export function applyAcademicLocalChange(
  documents: AcademicSyncDocument[],
  input: AcademicLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): AcademicSyncDocument[] {
  if (validate)
    academicSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  const state = new Map(documents.map((doc) => [academicResourceKey(doc.resource, doc.id), doc]));
  const resource = resourceOf(input),
    key = academicResourceKey(resource, input.id),
    current = state.get(key);
  const source = state.get(academicResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || !["planner", "timetable"].includes(source.data.type))
    fail("not_found");
  if (input.type === "completion.set") assertCompletionKey(input.source_id, input.data.source_key);
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (
    !["item.create", "completion.set", "planner.config", "timetable.config"].includes(input.type) &&
    (!current || current.deleted)
  )
    fail("not_found");
  const sourceDoc = source as Extract<AcademicSyncDocument, { resource: "source"; deleted: false }>;
  const version = current?.version ?? 0;
  if (input.type === "source.update") {
    state.set(key, {
      ...sourceDoc,
      version,
      data: {
        ...sourceDoc.data,
        ...input.data,
        type: sourceDoc.data.type,
        config_version: sourceDoc.data.config_version + 1,
      },
    });
  } else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<AcademicSyncDocument, { resource: "item"; deleted: false }> =>
        doc.resource === "item" && !doc.deleted && doc.source_id === input.source_id,
    );
    const data: SourceItem = {
      id: input.id,
      source_id: input.source_id,
      user_id: sourceDoc.data.user_id,
      kind: input.data.kind ?? "study",
      title: input.data.title,
      payload: input.data.payload ?? {},
      position: items.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1,
      hidden: false,
      created_by: actorId ?? sourceDoc.data.user_id,
      assignee_id: null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    const existing = current as Extract<AcademicSyncDocument, { resource: "item"; deleted: false }>;
    state.set(key, {
      ...existing,
      version,
      data: {
        ...existing.data,
        ...input.data,
        payload: input.data.payload === undefined ? existing.data.payload : input.data.payload,
      },
    });
  } else if (input.type === "item.delete") {
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: true, data: null });
  } else if (input.type === "completion.set") {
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
  } else if (input.type === "planner.config" || input.type === "timetable.config") {
    let config = sourceDoc.data.config;
    if (input.type === "planner.config") {
      for (const mutation of input.data.mutations) {
        const result = mutatePlannerConfig(config, mutation);
        config = result.ok ? result.config : fail(result.error);
      }
    } else {
      for (const mutation of input.data.mutations) {
        const result = mutateTimetableConfig(config, mutation);
        config = result.ok ? result.config : fail(result.error);
      }
    }
    state.set(key, {
      ...sourceDoc,
      version,
      data: { ...sourceDoc.data, config, config_version: sourceDoc.data.config_version + 1 },
    });
  }
  return [...state.values()];
}

export function academicSources(documents: AcademicSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents)
    if (doc.resource === "item" && !doc.deleted)
      (items.get(doc.source_id) ?? (items.set(doc.source_id, []), items.get(doc.source_id)!)).push(doc.data);
  return documents
    .filter(
      (doc): doc is Extract<AcademicSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted,
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }));
}

export function academicDoneKeys(documents: AcademicSyncDocument[], prefix = "") {
  return new Set(
    documents
      .filter((doc) => doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix))
      .map((doc) => doc.id),
  );
}

export function academicAuthors(documents: AcademicSyncDocument[], prefix = "") {
  return Object.fromEntries(
    documents
      .filter(
        (doc): doc is Extract<AcademicSyncDocument, { resource: "completion"; deleted: false }> =>
          doc.resource === "completion" && !doc.deleted && inScope(doc.id, prefix),
      )
      .map((doc) => [doc.id, doc.data.user_id]),
  );
}

export function overlayAcademicCompletions<T>(remote: Map<string, T>, local: Map<string, T>, sourceIds: Set<string>) {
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

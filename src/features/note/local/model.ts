import { academicResourceKey } from "../../academic/local/model";
import { noteSyncOperationSchema, type NoteLocalChange, type NoteSyncDocument } from "../../../../shared/note/sync";
import type { SourceItem } from "../../../../shared/types";
import type { SourceWithItems } from "../../../lib/sources";
export type { NoteLocalChange } from "../../../../shared/note/sync";
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
export function applyNoteLocalChange(
  documents: NoteSyncDocument[],
  input: NoteLocalChange,
  validate = true,
  actorId?: string,
): NoteSyncDocument[] {
  if (validate)
    noteSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  const state = new Map(documents.map((doc) => [academicResourceKey(doc.resource, doc.id) as string, doc])),
    resource = input.type.startsWith("source.") ? "source" : ("item" as "source" | "item"),
    key = academicResourceKey(resource, input.id),
    current = state.get(key),
    source = state.get(academicResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || source.data.type !== "note") fail("not_found");
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (input.type !== "item.create" && input.type !== "source.update" && (!current || current.deleted))
    fail("not_found");
  const sourceDoc = source as Extract<NoteSyncDocument, { resource: "source"; deleted: false }>,
    version = current?.version ?? 0;
  if (input.type === "source.update")
    state.set(key, {
      ...sourceDoc,
      version,
      data: { ...sourceDoc.data, ...input.data, type: "note", config_version: sourceDoc.data.config_version + 1 },
    });
  else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<NoteSyncDocument, { resource: "item"; deleted: false }> =>
        doc.resource === "item" && !doc.deleted && doc.source_id === input.source_id,
    );
    const data: SourceItem = {
      id: input.id,
      source_id: input.source_id,
      user_id: sourceDoc.data.user_id,
      kind: input.data.kind ?? "note",
      title: input.data.title,
      payload: input.data.payload ?? {},
      position: items.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1,
      hidden: false,
      created_by: actorId ?? sourceDoc.data.user_id,
      assignee_id: null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    const existing = current as Extract<NoteSyncDocument, { resource: "item"; deleted: false }>;
    state.set(key, {
      ...existing,
      version,
      data: {
        ...existing.data,
        ...input.data,
        payload: input.data.payload === undefined ? existing.data.payload : input.data.payload,
      },
    });
  } else
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: true, data: null });
  return [...state.values()];
}
export function noteSources(documents: NoteSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents)
    if (doc.resource === "item" && !doc.deleted)
      (items.get(doc.source_id) ?? (items.set(doc.source_id, []), items.get(doc.source_id)!)).push(doc.data);
  return documents
    .filter(
      (doc): doc is Extract<NoteSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted,
    )
    .map((doc) => ({ ...doc.data, items: items.get(doc.id) ?? [] }));
}

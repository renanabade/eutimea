import {
  taskSyncOperationSchema,
  type TaskSyncDocument,
  type TaskSyncOperation,
  type TaskSyncResource,
} from "../../../../shared/tasks/sync";
import type { SourceItem } from "../../../../shared/types";
import { parseKey } from "../../../../shared/keys";
import type { SourceWithItems } from "../../../lib/sources";

type LocalChange<T> = T extends TaskSyncOperation ? Omit<T, "operation_id" | "base_version"> : never;
export type TaskLocalChange = LocalChange<TaskSyncOperation>;

export const taskResourceKey = (resource: TaskSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: TaskLocalChange) => change.type.split(".")[0] as TaskSyncResource;

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

export function applyTaskLocalChange(
  documents: TaskSyncDocument[],
  input: TaskLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): TaskSyncDocument[] {
  if (validate) {
    taskSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  }
  const resource = resourceOf(input);
  const key = taskResourceKey(resource, input.id);
  const state = new Map(documents.map((doc) => [taskResourceKey(doc.resource, doc.id), doc]));
  const current = state.get(key);
  const source = state.get(taskResourceKey("source", input.source_id));
  if (!source || source.deleted) fail("not_found");
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (input.type !== "item.create" && input.type !== "completion.set" && (!current || current.deleted))
    fail("not_found");
  const version = current?.version ?? 0;

  if (input.type === "source.update") {
    if (!current || current.deleted || current.resource !== "source") fail("not_found");
    state.set(key, { ...current, data: { ...current.data, ...input.data } });
  } else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<TaskSyncDocument, { resource: "item"; deleted: false }> =>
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

export function taskSources(documents: TaskSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents) {
    if (doc.resource !== "item" || doc.deleted) continue;
    const list = items.get(doc.source_id) ?? [];
    list.push(doc.data);
    items.set(doc.source_id, list);
  }
  return documents
    .filter(
      (doc): doc is Extract<TaskSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted,
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }))
    .sort((a, b) => a.position - b.position);
}

export function taskDoneKeys(documents: TaskSyncDocument[], prefix = ""): Set<string> {
  return new Set(
    documents
      .filter(
        (doc): doc is Extract<TaskSyncDocument, { resource: "completion"; deleted: false }> =>
          doc.resource === "completion" && !doc.deleted && doc.id.startsWith(prefix),
      )
      .map((doc) => doc.id),
  );
}

/** A réplica local é a autoridade para fontes de Tarefas quando está pronta. Isto remove também
 * conclusões remotas antigas ao reabrir offline; uma união simples só conseguia acrescentar. */
export function overlayTaskCompletions<T>(remote: Map<string, T>, local: Map<string, T>, taskSourceIds: Set<string>) {
  const result = new Map<string, T>();
  for (const [key, value] of remote) {
    try {
      if (taskSourceIds.has(parseKey(key).sourceId)) continue;
    } catch {
      /* conserva chave legada */
    }
    result.set(key, value);
  }
  for (const entry of local) result.set(...entry);
  return result;
}

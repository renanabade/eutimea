import {
  shoppingSyncOperationSchema,
  type ShoppingLocalChange,
  type ShoppingSyncDocument,
  type ShoppingSyncResource,
} from "../../../../shared/shopping/sync";
import { shoppingItemPayloadSchema } from "../../../../shared/schemas";
import { parseKey } from "../../../../shared/keys";
import type { SourceItem } from "../../../../shared/types";
import { shoppingTotal as total } from "../../../../shared/shopping";
import type { SourceWithItems } from "../../../lib/sources";

export type { ShoppingLocalChange } from "../../../../shared/shopping/sync";
export const shoppingResourceKey = (resource: ShoppingSyncResource, id: string) => JSON.stringify([resource, id]);
const resourceOf = (change: ShoppingLocalChange) => change.type.split(".")[0] as ShoppingSyncResource;
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
function assertShoppingKey(sourceId: string, key: string) {
  try {
    const parsed = parseKey(key);
    if (parsed.sourceId !== sourceId || parsed.occurrenceKey !== parsed.itemKey) throw new Error();
  } catch {
    fail("invalid_completion_key");
  }
}
function payload(input: Record<string, unknown> | undefined) {
  return shoppingItemPayloadSchema.parse({ preco: input?.preco ?? 0, qtde: input?.qtde ?? 1 });
}
export function applyShoppingLocalChange(
  documents: ShoppingSyncDocument[],
  input: ShoppingLocalChange,
  at: string,
  validate = true,
  actorId?: string,
): ShoppingSyncDocument[] {
  if (validate)
    shoppingSyncOperationSchema.parse({
      ...input,
      operation_id: "00000000-0000-4000-8000-000000000000",
      base_version: input.type === "item.create" ? null : 1,
    });
  const resource = resourceOf(input),
    key = shoppingResourceKey(resource, input.id);
  const state = new Map(documents.map((doc) => [shoppingResourceKey(doc.resource, doc.id), doc]));
  const current = state.get(key),
    source = state.get(shoppingResourceKey("source", input.source_id));
  if (!source || source.deleted || source.resource !== "source" || source.data.type !== "shopping") fail("not_found");
  const shoppingSource = source as Extract<ShoppingSyncDocument, { resource: "source"; deleted: false }>;
  if (input.type === "completion.set") assertShoppingKey(input.source_id, input.data.source_key);
  if (input.type === "item.create" && current && !current.deleted) fail("resource_id_unavailable");
  if (input.type !== "item.create" && input.type !== "completion.set" && (!current || current.deleted))
    fail("not_found");
  const version = current?.version ?? 0;
  if (input.type === "source.update") {
    if (!current || current.deleted || current.resource !== "source") fail("not_found");
    const sourceCurrent = current as Extract<ShoppingSyncDocument, { resource: "source"; deleted: false }>;
    state.set(key, {
      ...sourceCurrent,
      data: { ...sourceCurrent.data, ...input.data, type: "shopping" } as Extract<
        ShoppingSyncDocument,
        { resource: "source"; deleted: false }
      >["data"],
    });
  } else if (input.type === "item.create") {
    const items = [...state.values()].filter(
      (doc): doc is Extract<ShoppingSyncDocument, { resource: "item"; deleted: false }> =>
        doc.resource === "item" && !doc.deleted && doc.source_id === input.source_id,
    );
    const position = items.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1;
    const data: SourceItem = {
      id: input.id,
      source_id: input.source_id,
      user_id: shoppingSource.data.user_id,
      kind: input.data.kind ?? "item",
      title: input.data.title,
      payload: payload(input.data.payload),
      position,
      hidden: false,
      created_by: shoppingSource.data.user_id,
      assignee_id: input.data.assignee_id ?? null,
    };
    state.set(key, { resource: "item", id: input.id, source_id: input.source_id, version, deleted: false, data });
  } else if (input.type === "item.update") {
    if (!current || current.deleted || current.resource !== "item") fail("not_found");
    const item = current as Extract<ShoppingSyncDocument, { resource: "item"; deleted: false }>;
    state.set(key, {
      ...item,
      data: {
        ...item.data,
        ...input.data,
        payload: input.data.payload === undefined ? item.data.payload : payload(input.data.payload),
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
        user_id: actorId ?? shoppingSource.data.user_id,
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
export function shoppingSources(documents: ShoppingSyncDocument[]): SourceWithItems[] {
  const items = new Map<string, SourceItem[]>();
  for (const doc of documents)
    if (doc.resource === "item" && !doc.deleted)
      (items.get(doc.source_id) ?? (items.set(doc.source_id, []), items.get(doc.source_id)!)).push(doc.data);
  return documents
    .filter(
      (doc): doc is Extract<ShoppingSyncDocument, { resource: "source"; deleted: false }> =>
        doc.resource === "source" && !doc.deleted && doc.data.type === "shopping",
    )
    .map((doc) => ({ ...doc.data, items: (items.get(doc.id) ?? []).sort((a, b) => a.position - b.position) }))
    .sort((a, b) => a.position - b.position);
}
export function shoppingDoneKeys(documents: ShoppingSyncDocument[], prefix = "") {
  return new Set(
    documents
      .filter((doc) => doc.resource === "completion" && !doc.deleted && (prefix === "" || doc.id.startsWith(prefix)))
      .map((doc) => doc.id),
  );
}
export function overlayShoppingCompletions<T>(remote: Map<string, T>, local: Map<string, T>, sourceIds: Set<string>) {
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
export const shoppingTotal = total;

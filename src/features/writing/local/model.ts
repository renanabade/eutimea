import type { NotePage } from "../../../../shared/types";
import {
  writingSyncOperationSchema,
  type WritingLocalChange,
  type WritingSyncDocument,
} from "../../../../shared/writing/sync";

const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
type LivePageDocument = WritingSyncDocument & { deleted: false; data: NotePage };
const isLive = (doc: WritingSyncDocument | undefined): doc is LivePageDocument => !!doc && !doc.deleted;
export function applyWritingLocalChange(
  documents: WritingSyncDocument[],
  input: WritingLocalChange,
  userId: string,
): WritingSyncDocument[] {
  writingSyncOperationSchema.parse({
    ...input,
    operation_id: "00000000-0000-4000-8000-000000000000",
    base_version: input.type === "page.create" ? null : 1,
  });
  const state = new Map(documents.map((doc) => [doc.id, doc]));
  const current = state.get(input.id),
    version = current?.version ?? 0;
  if (input.type === "page.create") {
    if (current && !current.deleted) fail("resource_id_unavailable");
    if (input.data.parent_id) {
      const parent = state.get(input.data.parent_id);
      if (!parent || parent.deleted) fail("invalid_parent");
    }
    const siblings = [...state.values()]
      .filter(isLive)
      .filter((doc) => doc.data.parent_id === (input.data.parent_id ?? null));
    const data: NotePage = {
      id: input.id,
      user_id: userId,
      parent_id: input.data.parent_id ?? null,
      kind: input.data.kind,
      title: input.data.title ?? "",
      body: input.data.body ?? "",
      position: siblings.reduce((max, doc) => Math.max(max, doc.data.position), -1) + 1,
      updated_at: new Date().toISOString(),
    };
    state.set(input.id, { resource: "page", id: input.id, version, deleted: false, data });
  } else if (input.type === "page.update") {
    if (!current || current.deleted) fail("not_found");
    const live = current as LivePageDocument;
    if (input.data.parent_id === input.id) fail("circular_move");
    if (input.data.parent_id) {
      let parent = state.get(input.data.parent_id);
      const seen = new Set<string>();
      if (!parent || parent.deleted) fail("invalid_parent");
      while (parent && !parent.deleted) {
        if (parent.id === input.id || seen.has(parent.id)) fail("circular_move");
        seen.add(parent.id);
        if (!parent.data.parent_id) break;
        parent = state.get(parent.data.parent_id);
      }
    }
    state.set(input.id, { ...live, data: { ...live.data, ...input.data, updated_at: new Date().toISOString() } });
  } else {
    if (!current || current.deleted) fail("not_found");
    const drop = new Set([input.id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const doc of state.values())
        if (isLive(doc) && doc.data.parent_id && drop.has(doc.data.parent_id) && !drop.has(doc.id)) {
          drop.add(doc.id);
          changed = true;
        }
    }
    for (const id of drop) {
      const doc = state.get(id)!;
      state.set(id, { resource: "page", id, version: doc.version, deleted: true, data: null });
    }
  }
  return [...state.values()];
}

export const liveWritingPages = (documents: WritingSyncDocument[]) => documents.filter(isLive).map((doc) => doc.data);

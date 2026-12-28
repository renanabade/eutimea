import type { Category, Scenario } from "../../../../shared/types";
import {
  organizationSyncOperationSchema,
  type OrganizationDocument,
  type OrganizationLocalChange,
  type OrganizationResource,
} from "../../../../shared/organization/sync";

const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
export const organizationKey = (resource: OrganizationResource, id: string) => JSON.stringify([resource, id]);
type LiveDocument = OrganizationDocument & {
  deleted: false;
  data: Category | Scenario | { scenario_id: string | null };
};
const live = (doc: OrganizationDocument | undefined): doc is LiveDocument => !!doc && !doc.deleted;
const resourceOf = (change: OrganizationLocalChange): OrganizationResource =>
  change.type.startsWith("category.") ? "category" : change.type.startsWith("scenario.") ? "scenario" : "active";

export function projectOrganizationDocuments(
  documents: OrganizationDocument[],
  pending: Array<{ change: OrganizationLocalChange; receiptVersion: number | null; problem: string | null }>,
  userId: string,
) {
  let result = documents;
  for (const entry of pending) {
    if (entry.problem) continue;
    const current = result.find((doc) => doc.resource === resourceOf(entry.change) && doc.id === entry.change.id);
    if (entry.receiptVersion !== null && current && current.version >= entry.receiptVersion) continue;
    result = applyOrganizationLocalChange(result, entry.change, userId);
  }
  return result;
}

export function applyOrganizationLocalChange(
  documents: OrganizationDocument[],
  input: OrganizationLocalChange,
  userId: string,
): OrganizationDocument[] {
  organizationSyncOperationSchema.parse({
    ...input,
    operation_id: "00000000-0000-4000-8000-000000000000",
    base_version: input.type.endsWith(".create") ? null : 1,
  });
  const state = new Map(documents.map((doc) => [organizationKey(doc.resource, doc.id), doc]));
  const resource = resourceOf(input),
    key = organizationKey(resource, input.id),
    current = state.get(key),
    version = current?.version ?? 0;
  if (input.type === "category.create") {
    if (live(current)) fail("resource_id_unavailable");
    if (input.data.parent_id && !live(state.get(organizationKey("category", input.data.parent_id))))
      fail("invalid_parent");
    const siblings = [...state.values()].filter(
      (doc) =>
        live(doc) && doc.resource === "category" && (doc.data as Category).parent_id === (input.data.parent_id ?? null),
    );
    const data: Category = {
      id: input.id,
      user_id: userId,
      parent_id: input.data.parent_id ?? null,
      name: input.data.name,
      icon: input.data.icon ?? null,
      color: input.data.color ?? null,
      position: siblings.length,
      hidden: false,
    };
    state.set(key, { resource, id: input.id, version, deleted: false, data });
  } else if (input.type === "category.update") {
    if (!live(current) || current.resource !== "category") fail("not_found");
    const currentDoc = current as LiveDocument;
    if (input.data.parent_id === input.id) fail("circular_move");
    if (input.data.parent_id) {
      let parent = state.get(organizationKey("category", input.data.parent_id));
      const seen = new Set<string>();
      while (live(parent) && parent.resource === "category") {
        if (parent.id === input.id || seen.has(parent.id)) fail("circular_move");
        seen.add(parent.id);
        const id = (parent.data as Category).parent_id;
        if (!id) break;
        parent = state.get(organizationKey("category", id));
      }
      if (!live(parent)) fail("invalid_parent");
    }
    state.set(key, {
      ...currentDoc,
      data: { ...(currentDoc.data as Category), ...input.data },
    } as OrganizationDocument);
  } else if (input.type === "category.delete") {
    if (!live(current)) fail("not_found");
    const drop = new Set([input.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const doc of state.values())
        if (
          live(doc) &&
          doc.resource === "category" &&
          (doc.data as Category).parent_id &&
          drop.has((doc.data as Category).parent_id!) &&
          !drop.has(doc.id)
        ) {
          drop.add(doc.id);
          grew = true;
        }
    }
    for (const id of drop) {
      const doc = state.get(organizationKey("category", id))!;
      state.set(organizationKey("category", id), {
        resource: "category",
        id,
        version: doc.version,
        deleted: true,
        data: null,
      });
    }
  } else if (input.type === "scenario.create") {
    if (live(current)) fail("resource_id_unavailable");
    const scenarios = [...state.values()].filter((doc) => live(doc) && doc.resource === "scenario");
    state.set(key, {
      resource,
      id: input.id,
      version,
      deleted: false,
      data: { id: input.id, user_id: userId, name: input.data.name, position: scenarios.length } as Scenario,
    });
    const activeKey = organizationKey("active", userId),
      active = state.get(activeKey);
    state.set(activeKey, {
      resource: "active",
      id: userId,
      version: active?.version ?? 0,
      deleted: false,
      data: { scenario_id: input.id },
    });
  } else if (input.type === "scenario.rename") {
    if (!live(current) || current.resource !== "scenario") fail("not_found");
    const currentDoc = current as LiveDocument;
    state.set(key, {
      ...currentDoc,
      data: { ...(currentDoc.data as Scenario), name: input.data.name },
    } as OrganizationDocument);
  } else if (input.type === "scenario.delete") {
    if (!live(current)) fail("not_found");
    state.set(key, { resource, id: input.id, version, deleted: true, data: null });
    const activeKey = organizationKey("active", userId),
      active = state.get(activeKey);
    if (live(active) && (active.data as { scenario_id: string | null }).scenario_id === input.id)
      state.set(activeKey, { ...active, data: { scenario_id: null } });
  } else {
    if (!live(current) || current.resource !== "active") fail("not_found");
    if (input.data.scenario_id && !live(state.get(organizationKey("scenario", input.data.scenario_id))))
      fail("not_found");
    const currentDoc = current as LiveDocument;
    state.set(key, { ...currentDoc, data: { scenario_id: input.data.scenario_id } } as OrganizationDocument);
  }
  return [...state.values()];
}

export function organizationView(documents: OrganizationDocument[]) {
  const categories = documents
    .filter((doc) => live(doc) && doc.resource === "category")
    .map((doc) => doc.data as Category)
    .sort((a, b) => a.position - b.position);
  const scenarios = documents
    .filter((doc) => live(doc) && doc.resource === "scenario")
    .map((doc) => doc.data as Scenario)
    .sort((a, b) => a.position - b.position);
  const active = documents.find((doc) => live(doc) && doc.resource === "active");
  return {
    categories,
    scenarios,
    activeScenarioId: active && live(active) ? (active.data as { scenario_id: string | null }).scenario_id : null,
  };
}

import type { Env } from "../env";
import type { SourceItem } from "../../shared/types";
import type {
  ShoppingSourceDocument,
  ShoppingSyncDocument,
  ShoppingSyncOperation,
  ShoppingSyncPage,
  ShoppingSyncPull,
  ShoppingSyncResource,
  ShoppingSyncResult,
} from "../../shared/shopping/sync";
import { parseKey } from "../../shared/keys";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import { setCompletion } from "../sources/completion";
import { updateSourceCommand } from "../sources/commands";
export type ShoppingSyncErrorCode =
  | "not_found"
  | "not_shopping"
  | "idempotency_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "resource_id_unavailable";
export class ShoppingSyncError extends Error {
  constructor(readonly code: ShoppingSyncErrorCode) {
    super(code);
  }
}
type VersionRow = {
  resource: ShoppingSyncResource;
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
type Receipt = {
  resource: ShoppingSyncResource;
  id: string;
  source_id: string;
  version: number | null;
  input_hash: string;
};
const json = (value: string) => {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
};
async function hash(value: unknown) {
  const canonical = (x: any): any =>
    Array.isArray(x)
      ? x.map(canonical)
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.entries(x)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : x;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical(value))));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function ids(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      "SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1 WHERE s.type='shopping' AND (s.user_id=?1 OR m.user_id IS NOT NULL)",
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}
async function document(env: Env, row: VersionRow, viewer: string): Promise<ShoppingSyncDocument | null> {
  if (row.deleted)
    return {
      resource: row.resource,
      id: row.id,
      source_id: row.source_id,
      version: row.version,
      deleted: true,
      data: null,
    };
  if (row.resource === "source") {
    const s = await env.DB.prepare(
      "SELECT s.*,CASE WHEN s.user_id!=?2 THEN 'member' WHEN EXISTS(SELECT 1 FROM source_members sm WHERE sm.source_id=s.id) THEN 'owner' END shared_role,(SELECT u.display_name FROM users u WHERE u.id=s.user_id) owner_name,(SELECT hide_today FROM user_source_prefs p WHERE p.user_id=?2 AND p.source_id=s.id) hide_today FROM sources s WHERE s.id=?1 AND s.type='shopping'",
    )
      .bind(row.id, viewer)
      .first<any>();
    if (!s) return null;
    const cats = await env.DB.prepare("SELECT category_id FROM source_categories WHERE source_id=?1 ORDER BY position")
      .bind(row.id)
      .all<{ category_id: string }>();
    const data: ShoppingSourceDocument = {
      id: s.id,
      user_id: s.user_id,
      type: "shopping",
      title: await decryptTitle(env.DB, env, "sources", s),
      icon: s.icon,
      color: s.color,
      config: await decorateSourceConfigForClient(env.DB, env, "sources", s, json(s.config_json)),
      position: s.position,
      hidden: s.hidden === 1,
      archived_at: s.archived_at ?? null,
      category_ids: cats.results.map((c) => c.category_id),
      scenario_id: s.scenario_id ?? null,
      ...(s.shared_role ? { shared_role: s.shared_role } : {}),
      ...(s.shared_role === "member" ? { owner_name: s.owner_name ?? null } : {}),
      ...(s.hide_today ? { hide_today: true } : {}),
    };
    return { resource: "source", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data };
  }
  if (row.resource === "item") {
    const item = await env.DB.prepare("SELECT i.* FROM source_items i WHERE i.id=?1 AND i.source_id=?2")
      .bind(row.id, row.source_id)
      .first<any>();
    if (!item) return null;
    const plain = await decryptItemFields(env.DB, env, item, json(item.payload_json));
    const data: SourceItem = {
      id: item.id,
      source_id: item.source_id,
      user_id: item.user_id,
      kind: item.kind,
      title: plain.title,
      payload: plain.payload,
      position: item.position,
      hidden: item.hidden === 1,
      created_by: item.created_by,
      assignee_id: null,
    };
    return { resource: "item", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data };
  }
  const completion = await env.DB.prepare(
    "SELECT source_key,source_id,done,completed_at,updated_at,user_id FROM completion_log WHERE source_key=?1 AND source_id=?2",
  )
    .bind(row.id, row.source_id)
    .first<any>();
  return completion
    ? {
        resource: "completion",
        id: row.id,
        source_id: row.source_id,
        version: row.version,
        deleted: false,
        data: { ...completion, done: true },
      }
    : null;
}
export async function pullShopping(env: Env, userId: string, query: ShoppingSyncPull): Promise<ShoppingSyncPage> {
  const accessible = await ids(env.DB, userId),
    clock = await env.DB.prepare("SELECT version FROM shopping_sync_clock WHERE singleton=1").first<{
      version: number;
    }>();
  if (!clock || query.after > (query.until ?? clock.version) || (query.until ?? clock.version) > clock.version)
    throw new ShoppingSyncError("invalid_cursor");
  const until = query.until ?? clock.version,
    rows = await env.DB.prepare(
      "SELECT * FROM shopping_sync_versions WHERE version>?1 AND version<=?2 AND ((deleted=1 AND owner_id=?4) OR source_id IN (SELECT value FROM json_each(?5))) ORDER BY version LIMIT ?3",
    )
      .bind(query.after, until, query.limit + 1, userId, JSON.stringify(accessible))
      .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit),
    documents = await Promise.all(
      bounded
        .filter((row) => (row.deleted && row.owner_id === userId) || accessible.includes(row.source_id))
        .map((row) => document(env, row, userId)),
    );
  return {
    documents: documents.filter((d): d is ShoppingSyncDocument => !!d),
    accessible_source_ids: accessible,
    after: rows.results.length > query.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > query.limit,
  };
}
async function applyShoppingOperationOnce(
  env: Env,
  userId: string,
  operation: ShoppingSyncOperation,
): Promise<ShoppingSyncResult> {
  const resource = operation.type.split(".")[0] as ShoppingSyncResource,
    inputHash = await hash(operation),
    access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access) throw new ShoppingSyncError("not_found");
  if (access.type !== "shopping") throw new ShoppingSyncError("not_shopping");
  if (operation.type === "source.update" && operation.id !== operation.source_id)
    throw new ShoppingSyncError("invalid_sync_operation");
  if (operation.type === "completion.set") {
    if (operation.id !== operation.data.source_key) throw new ShoppingSyncError("invalid_sync_operation");
    try {
      const parsed = parseKey(operation.id);
      if (parsed.sourceId !== operation.source_id || parsed.occurrenceKey !== parsed.itemKey) throw new Error();
    } catch {
      throw new ShoppingSyncError("invalid_sync_operation");
    }
  }
  const receipt = await env.DB.prepare(
    "SELECT resource,id,source_id,version,input_hash FROM shopping_sync_receipts WHERE user_id=?1 AND operation_id=?2",
  )
    .bind(userId, operation.operation_id)
    .first<Receipt>();
  if (receipt) {
    if (
      receipt.input_hash !== inputHash ||
      receipt.resource !== resource ||
      receipt.id !== operation.id ||
      receipt.source_id !== operation.source_id
    )
      throw new ShoppingSyncError("idempotency_conflict");
    return {
      status: "applied",
      operation_id: operation.operation_id,
      resource,
      id: operation.id,
      version: receipt.version!,
      duplicate: true,
    };
  }
  const current = await env.DB.prepare(
    "SELECT * FROM shopping_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
  )
    .bind(resource, operation.id, operation.source_id)
    .first<VersionRow>();
  if (
    (current?.version ?? null) !== operation.base_version ||
    (current?.deleted && operation.type !== "completion.set")
  )
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current, userId) : null,
    };
  const commit = async (statements: D1PreparedStatement[]) => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO shopping_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5,?6,?7)",
      ).bind(
        userId,
        operation.operation_id,
        resource,
        operation.id,
        operation.source_id,
        inputHash,
        operation.base_version,
      ),
      ...statements,
      env.DB.prepare(
        "UPDATE shopping_sync_receipts SET version=(SELECT version FROM shopping_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3) WHERE user_id=?4 AND operation_id=?5",
      ).bind(resource, operation.id, operation.source_id, userId, operation.operation_id),
    ]);
    const row = await env.DB.prepare("SELECT version FROM shopping_sync_receipts WHERE user_id=?1 AND operation_id=?2")
      .bind(userId, operation.operation_id)
      .first<{ version: number | null }>();
    if (row?.version == null) throw new ShoppingSyncError("invalid_sync_operation");
    return row.version;
  };
  let version: number;
  if (operation.type === "item.create") {
    const prepared = await prepareSourceItemCreateBatch(env, userId, operation.source_id, [operation.data], undefined, [
      operation.id,
    ]);
    if (!prepared.ok) throw new ShoppingSyncError("invalid_sync_operation");
    version = await commit(prepared.statements);
  } else if (operation.type === "item.update") {
    const prepared = await prepareSourceItemUpdate(env, userId, operation.source_id, operation.id, operation.data);
    if (!prepared.ok) throw new ShoppingSyncError("not_found");
    version = await commit(prepared.statements);
  } else if (operation.type === "item.delete")
    version = await commit([
      env.DB.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(operation.id, operation.source_id),
    ]);
  else if (operation.type === "source.update") {
    const result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (statements) =>
      commit(statements),
    );
    if (!result.ok) throw new ShoppingSyncError("not_found");
    const row = await env.DB.prepare("SELECT version FROM shopping_sync_versions WHERE resource='source' AND id=?1")
      .bind(operation.source_id)
      .first<{ version: number }>();
    version = row!.version;
  } else {
    const result = await setCompletion(env.DB, userId, operation.data, (statements) => commit(statements));
    if (!result.ok) throw new ShoppingSyncError("not_found");
    const row = await env.DB.prepare("SELECT version FROM shopping_sync_versions WHERE resource='completion' AND id=?1")
      .bind(operation.id)
      .first<{ version: number }>();
    version = row!.version;
  }
  return {
    status: "applied",
    operation_id: operation.operation_id,
    resource,
    id: operation.id,
    version,
    duplicate: false,
  };
}

/**
 * The comparison trigger aborts the batch when another write got in between reading the version and the commit;
 * that is a conflict, not a 500 error. The whole batch is rolled back, so just return the current one.
 */
export async function applyShoppingOperation(
  env: Env,
  userId: string,
  operation: ShoppingSyncOperation,
): Promise<ShoppingSyncResult> {
  try {
    return await applyShoppingOperationOnce(env, userId, operation);
  } catch (error) {
    if (!String(error).includes("shopping_version_conflict")) throw error;
    const row = await env.DB.prepare(
      "SELECT * FROM shopping_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
    )
      .bind(operation.type.split(".")[0], operation.id, operation.source_id)
      .first<VersionRow>();
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: row ? await document(env, row, userId) : null,
    };
  }
}

import type { Env } from "../env";
import type { SourceItem } from "../../shared/types";
import type {
  ListSourceDocument,
  ListSyncDocument,
  ListSyncOperation,
  ListSyncPage,
  ListSyncPull,
  ListSyncResource,
  ListSyncResult,
} from "../../shared/list/sync";
import { parseKey } from "../../shared/keys";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import { setCompletion } from "../sources/completion";
import { updateSourceCommand } from "../sources/commands";

export type ListSyncErrorCode =
  | "not_found"
  | "not_list"
  | "idempotency_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "resource_id_unavailable"
  | "account_mismatch";
export class ListSyncError extends Error {
  constructor(readonly code: ListSyncErrorCode) {
    super(code);
  }
}
type VersionRow = {
  resource: ListSyncResource;
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
type ReceiptRow = {
  resource: ListSyncResource;
  id: string;
  source_id: string;
  version: number | null;
  input_hash: string;
};
const parseJson = (value: string): Record<string, unknown> => {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
};

async function hashOperation(operation: ListSyncOperation): Promise<string> {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, entry]) => [key, canonical(entry)]),
          )
        : value;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical(operation))));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function accessibleListSourceIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1
    WHERE s.type='list' AND (s.user_id=?1 OR m.user_id IS NOT NULL) ORDER BY s.id`,
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}
async function sourceDocument(env: Env, row: VersionRow, viewerId: string): Promise<ListSyncDocument | null> {
  if (row.deleted)
    return {
      resource: "source",
      id: row.id,
      source_id: row.source_id,
      version: row.version,
      deleted: true,
      data: null,
    };
  const source = await env.DB.prepare(
    `SELECT s.*,
      CASE WHEN s.user_id!=?2 THEN 'member' WHEN EXISTS(SELECT 1 FROM source_members sm WHERE sm.source_id=s.id) THEN 'owner' END shared_role,
      (SELECT u.display_name FROM users u WHERE u.id=s.user_id) owner_name,
      (SELECT hide_today FROM user_source_prefs p WHERE p.user_id=?2 AND p.source_id=s.id) hide_today
    FROM sources s WHERE s.id=?1 AND s.type='list'`,
  )
    .bind(row.id, viewerId)
    .first<any>();
  if (!source) return null;
  const categories = await env.DB.prepare(
    "SELECT category_id FROM source_categories WHERE source_id=?1 ORDER BY position",
  )
    .bind(row.id)
    .all<{ category_id: string }>();
  const memberRows = await env.DB.prepare(
    `SELECT u.id user_id,u.display_name name,CASE WHEN u.id=s.user_id THEN 'owner' ELSE 'editor' END role
    FROM sources s JOIN users u ON u.id=s.user_id OR EXISTS(SELECT 1 FROM source_members m WHERE m.source_id=s.id AND m.user_id=u.id)
    WHERE s.id=?1 ORDER BY CASE WHEN u.id=s.user_id THEN 0 ELSE 1 END,u.id`,
  )
    .bind(row.id)
    .all<{ user_id: string; name: string | null; role: "owner" | "editor" }>();
  const data: ListSourceDocument = {
    id: source.id,
    user_id: source.user_id,
    type: "list",
    title: await decryptTitle(env.DB, env, "sources", source),
    icon: source.icon,
    color: source.color,
    config: await decorateSourceConfigForClient(env.DB, env, "sources", source, parseJson(source.config_json)),
    position: source.position,
    hidden: source.hidden === 1,
    archived_at: source.archived_at ?? null,
    scenario_id: source.scenario_id ?? null,
    category_ids: categories.results.map((entry) => entry.category_id),
    ...(source.shared_role ? { shared_role: source.shared_role } : {}),
    ...(source.shared_role === "member" ? { owner_name: source.owner_name ?? null } : {}),
    ...(source.hide_today ? { hide_today: true } : {}),
    members: memberRows.results.map((member) => ({ ...member, me: member.user_id === viewerId })),
  };
  return { resource: "source", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data };
}
async function itemDocument(env: Env, row: VersionRow): Promise<ListSyncDocument | null> {
  if (row.deleted)
    return { resource: "item", id: row.id, source_id: row.source_id, version: row.version, deleted: true, data: null };
  const item = await env.DB.prepare("SELECT i.* FROM source_items i WHERE i.id=?1 AND i.source_id=?2")
    .bind(row.id, row.source_id)
    .first<any>();
  if (!item) return null;
  const plain = await decryptItemFields(env.DB, env, item, parseJson(item.payload_json));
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
async function completionDocument(env: Env, row: VersionRow): Promise<ListSyncDocument | null> {
  if (row.deleted)
    return {
      resource: "completion",
      id: row.id,
      source_id: row.source_id,
      version: row.version,
      deleted: true,
      data: null,
    };
  const data = await env.DB.prepare(
    "SELECT source_key,source_id,done,completed_at,updated_at,user_id FROM completion_log WHERE source_key=?1 AND source_id=?2",
  )
    .bind(row.id, row.source_id)
    .first<any>();
  if (!data) return null;
  return {
    resource: "completion",
    id: row.id,
    source_id: row.source_id,
    version: row.version,
    deleted: false,
    data: { ...data, done: true },
  };
}
async function document(env: Env, row: VersionRow, viewerId: string) {
  if (row.resource === "source") return sourceDocument(env, row, viewerId);
  if (row.resource === "item") return itemDocument(env, row);
  return completionDocument(env, row);
}
export async function pullLists(env: Env, userId: string, query: ListSyncPull): Promise<ListSyncPage> {
  const accessible_source_ids = await accessibleListSourceIds(env.DB, userId);
  const clock = await env.DB.prepare("SELECT version FROM list_sync_clock WHERE singleton=1").first<{
    version: number;
  }>();
  if (!clock) throw new Error("list_sync_missing_clock");
  const until = query.until ?? clock.version;
  if (query.after > until || until > clock.version || query.snapshot) throw new ListSyncError("invalid_cursor");
  const rows = await env.DB.prepare(
    `SELECT v.* FROM list_sync_versions v WHERE v.version>?1 AND v.version<=?2
    AND ((v.deleted=1 AND v.owner_id=?4) OR v.source_id IN (SELECT value FROM json_each(?5))) ORDER BY v.version LIMIT ?3`,
  )
    .bind(query.after, until, query.limit + 1, userId, JSON.stringify(accessible_source_ids))
    .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit);
  const documents = await Promise.all(
    bounded
      .filter((row) => (row.deleted && row.owner_id === userId) || accessible_source_ids.includes(row.source_id))
      .map((row) => document(env, row, userId)),
  );
  const has_more = rows.results.length > query.limit;
  return {
    documents: documents.filter((entry): entry is ListSyncDocument => entry !== null),
    accessible_source_ids,
    after: has_more ? bounded[bounded.length - 1]!.version : until,
    until,
    has_more,
  };
}
function receiptResult(
  row: ReceiptRow | null,
  operation: ListSyncOperation,
  inputHash: string,
  duplicate: boolean,
): ListSyncResult | null {
  if (!row) return null;
  const resource = operation.type.split(".")[0] as ListSyncResource;
  if (
    row.input_hash !== inputHash ||
    row.resource !== resource ||
    row.id !== operation.id ||
    row.source_id !== operation.source_id
  )
    throw new ListSyncError("idempotency_conflict");
  if (row.version === null) throw new Error("list_sync_incomplete_receipt");
  return {
    status: "applied",
    operation_id: operation.operation_id,
    resource,
    id: operation.id,
    version: row.version,
    duplicate,
  };
}
async function current(env: Env, userId: string, resource: ListSyncResource, id: string, sourceId: string) {
  const row = await env.DB.prepare("SELECT * FROM list_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3")
    .bind(resource, id, sourceId)
    .first<VersionRow>();
  return row ? document(env, row, userId) : null;
}
async function commit(
  env: Env,
  userId: string,
  operation: ListSyncOperation,
  hash: string,
  statements: D1PreparedStatement[],
) {
  const resource = operation.type.split(".")[0] as ListSyncResource;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO list_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5,?6,?7)`,
    ).bind(userId, operation.operation_id, resource, operation.id, operation.source_id, hash, operation.base_version),
    ...statements,
    env.DB.prepare(
      `UPDATE list_sync_receipts SET version=(SELECT version FROM list_sync_versions WHERE resource=?1 AND id=?2) WHERE user_id=?3 AND operation_id=?4`,
    ).bind(resource, operation.id, userId, operation.operation_id),
  ]);
}
export async function applyListOperation(
  env: Env,
  userId: string,
  operation: ListSyncOperation,
): Promise<ListSyncResult> {
  const resource = operation.type.split(".")[0] as ListSyncResource,
    hash = await hashOperation(operation);
  const readReceipt = () =>
    env.DB.prepare(
      "SELECT resource,id,source_id,version,input_hash FROM list_sync_receipts WHERE user_id=?1 AND operation_id=?2",
    )
      .bind(userId, operation.operation_id)
      .first<ReceiptRow>();
  const access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access) throw new ListSyncError("not_found");
  if (access.type !== "list") throw new ListSyncError("not_list");
  if (operation.type === "source.update" && operation.id !== operation.source_id)
    throw new ListSyncError("invalid_sync_operation");
  if (operation.type === "completion.set") {
    if (operation.id !== operation.data.source_key) throw new ListSyncError("invalid_sync_operation");
    try {
      const parsed = parseKey(operation.id);
      if (
        parsed.sourceId !== operation.source_id ||
        !/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey) ||
        !parsed.itemKey
      )
        throw new Error("bad_key");
    } catch {
      throw new ListSyncError("invalid_sync_operation");
    }
  }
  const replay = receiptResult(await readReceipt(), operation, hash, true);
  if (replay) return replay;
  const before = await current(env, userId, resource, operation.id, operation.source_id);
  const mayRestoreCompletion = operation.type === "completion.set" && operation.data.done && before?.deleted;
  if ((before?.version ?? null) !== operation.base_version || (before?.deleted && !mayRestoreCompletion))
    return { status: "conflict", operation_id: operation.operation_id, current: before };
  try {
    if (operation.type === "item.create") {
      const prepared = await prepareSourceItemCreateBatch(
        env,
        userId,
        operation.source_id,
        [operation.data],
        undefined,
        [operation.id],
      );
      if (!prepared.ok)
        throw new ListSyncError(prepared.error === "not_found" ? "not_found" : "invalid_sync_operation");
      await commit(env, userId, operation, hash, prepared.statements);
    } else if (operation.type === "item.update") {
      const prepared = await prepareSourceItemUpdate(env, userId, operation.source_id, operation.id, operation.data);
      if (!prepared.ok)
        throw new ListSyncError(prepared.error === "not_found" ? "not_found" : "invalid_sync_operation");
      await commit(env, userId, operation, hash, prepared.statements);
    } else if (operation.type === "item.delete") {
      await commit(env, userId, operation, hash, [
        env.DB.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(operation.id, operation.source_id),
      ]);
    } else if (operation.type === "source.update") {
      const result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (statements) =>
        commit(env, userId, operation, hash, statements),
      );
      if (!result.ok) throw new ListSyncError(result.error === "not_found" ? "not_found" : "invalid_sync_operation");
    } else {
      const result = await setCompletion(env.DB, userId, operation.data, (statements) =>
        commit(env, userId, operation, hash, statements),
      );
      if (!result.ok) throw new ListSyncError("not_found");
    }
  } catch (error) {
    const completed = receiptResult(await readReceipt(), operation, hash, true);
    if (completed) return completed;
    const changed = await current(env, userId, resource, operation.id, operation.source_id);
    if ((changed?.version ?? null) !== operation.base_version)
      return { status: "conflict", operation_id: operation.operation_id, current: changed };
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: source_items.id"))
      throw new ListSyncError("resource_id_unavailable");
    throw error;
  }
  const done = receiptResult(await readReceipt(), operation, hash, false);
  if (!done) throw new Error("list_sync_missing_receipt");
  return done;
}

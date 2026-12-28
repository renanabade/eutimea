import type { Env } from "../env";
import type { SourceItem, SourceType } from "../../shared/types";
import type {
  TaskSourceDocument,
  TaskSyncDocument,
  TaskSyncOperation,
  TaskSyncPage,
  TaskSyncPull,
  TaskSyncResource,
  TaskSyncResult,
} from "../../shared/tasks/sync";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import { setCompletion } from "../sources/completion";
import { updateSourceCommand } from "../sources/commands";

export type TaskSyncErrorCode =
  | "not_found"
  | "not_tasks"
  | "idempotency_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "resource_id_unavailable"
  | "account_mismatch";
export class TaskSyncError extends Error {
  constructor(readonly code: TaskSyncErrorCode) {
    super(code);
  }
}

type VersionRow = {
  resource: TaskSyncResource;
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
type ReceiptRow = {
  resource: TaskSyncResource;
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

async function hashOperation(operation: TaskSyncOperation): Promise<string> {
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
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(operation)));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function accessibleTaskSourceIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1
     WHERE s.type='tasks' AND (s.user_id=?1 OR m.user_id IS NOT NULL) ORDER BY s.id`,
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}

async function sourceDocument(env: Env, row: VersionRow, viewerId: string): Promise<TaskSyncDocument | null> {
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
     FROM sources s WHERE s.id=?1 AND s.type='tasks'`,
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
  const data: TaskSourceDocument = {
    id: source.id,
    user_id: source.user_id,
    type: source.type as SourceType,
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

async function itemDocument(env: Env, row: VersionRow): Promise<TaskSyncDocument | null> {
  if (row.deleted)
    return { resource: "item", id: row.id, source_id: row.source_id, version: row.version, deleted: true, data: null };
  const item = await env.DB.prepare(
    `SELECT i.*,(SELECT user_id FROM source_item_assignees a WHERE a.item_id=i.id) assignee_id
     FROM source_items i WHERE i.id=?1 AND i.source_id=?2`,
  )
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
    assignee_id: item.assignee_id ?? null,
  };
  return { resource: "item", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data };
}

async function completionDocument(env: Env, row: VersionRow): Promise<TaskSyncDocument | null> {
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

async function document(env: Env, row: VersionRow, viewerId: string): Promise<TaskSyncDocument | null> {
  if (row.resource === "source") return sourceDocument(env, row, viewerId);
  if (row.resource === "item") return itemDocument(env, row);
  return completionDocument(env, row);
}

const currentTaskAccessSql = `EXISTS(
    SELECT 1 FROM sources s
    LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?3
    WHERE s.id=v.source_id AND s.type='tasks' AND (s.user_id=?3 OR m.user_id IS NOT NULL)
  )`;
const visibleVersionsSql = `SELECT v.* FROM task_sync_versions v
  WHERE v.version>?1 AND v.version<=?2
    AND ((v.deleted=1 AND v.owner_id=?3) OR ${currentTaskAccessSql})`;

async function resolveDocuments(env: Env, viewerId: string, rows: VersionRow[]) {
  // A versão é um histórico global. O dono/membro gravado nela ajuda a ordenar o
  // feed, mas não é autorização atual: uma transferência e uma revogação podem
  // acontecer depois que a versão foi criada. Revalide a fonte antes de decifrar
  // e materializar qualquer documento, inclusive nas continuações de snapshot.
  const accessible = new Set(await accessibleTaskSourceIds(env.DB, viewerId));
  const resolved = await Promise.all(
    rows
      .filter((row) => (row.deleted && row.owner_id === viewerId) || accessible.has(row.source_id))
      .map((row) => document(env, row, viewerId)),
  );
  return resolved.filter((entry): entry is TaskSyncDocument => entry !== null);
}

async function hasLaterVisibleSource(env: Env, userId: string, sourceId: string, after: number, until: number) {
  const row = await env.DB.prepare(`${visibleVersionsSql} AND v.source_id!=?4 LIMIT 1`)
    .bind(after, until, userId, sourceId)
    .first<VersionRow>();
  return !!row;
}

export async function pullTasks(env: Env, userId: string, query: TaskSyncPull): Promise<TaskSyncPage> {
  const accessible_source_ids = await accessibleTaskSourceIds(env.DB, userId);
  const clock = await env.DB.prepare("SELECT version FROM task_sync_clock WHERE singleton=1").first<{
    version: number;
  }>();
  if (!clock) throw new Error("task_sync_missing_clock");
  const until = query.until ?? clock.version;
  if (query.after > until || until > clock.version) throw new TaskSyncError("invalid_cursor");
  if (query.snapshot) {
    const continuation = query.snapshot;
    if (
      continuation.source_version <= query.after ||
      continuation.source_version > until ||
      continuation.after > until
    ) {
      throw new TaskSyncError("invalid_cursor");
    }
    // Access can disappear between pages.  Finish this continuation without
    // exposing another row; the final manifest will remove the local source.
    if (!accessible_source_ids.includes(continuation.source_id)) {
      const after = continuation.source_version;
      return {
        documents: [],
        accessible_source_ids,
        after: after < until ? after : until,
        until,
        has_more: after < until,
      };
    }
    const rows = await env.DB.prepare(
      `SELECT v.* FROM task_sync_versions v
       WHERE v.source_id=?1 AND v.version>?2 AND v.version<=?3
       ORDER BY v.version LIMIT ?4`,
    )
      .bind(continuation.source_id, continuation.after, until, query.limit + 1)
      .all<VersionRow>();
    const more = rows.results.length > query.limit;
    const page = rows.results.slice(0, query.limit);
    if (more) {
      return {
        documents: await resolveDocuments(env, userId, page),
        accessible_source_ids,
        after: query.after,
        until,
        has_more: true,
        snapshot: { ...continuation, after: page[page.length - 1]!.version },
      };
    }
    const after = (await hasLaterVisibleSource(env, userId, continuation.source_id, continuation.source_version, until))
      ? continuation.source_version
      : until;
    return {
      documents: await resolveDocuments(env, userId, page),
      accessible_source_ids,
      after,
      until,
      has_more: after < until,
    };
  }

  const rows = await env.DB.prepare(`${visibleVersionsSql} ORDER BY v.version LIMIT ?4`)
    .bind(query.after, until, userId, query.limit + 1)
    .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit);
  const sourceIndex = bounded.findIndex(
    (row) => row.resource === "source" && !row.deleted && accessible_source_ids.includes(row.source_id),
  );
  if (sourceIndex >= 0) {
    const source = bounded[sourceIndex]!;
    const prefix = bounded.slice(0, sourceIndex);
    const remaining = query.limit - prefix.length;
    const snapshotRows = await env.DB.prepare(
      `SELECT v.* FROM task_sync_versions v
       WHERE v.source_id=?1 AND v.version<=?2 ORDER BY v.version LIMIT ?3`,
    )
      .bind(source.source_id, until, remaining + 1)
      .all<VersionRow>();
    const more = snapshotRows.results.length > remaining;
    const page = snapshotRows.results.slice(0, remaining);
    if (more) {
      return {
        documents: await resolveDocuments(env, userId, [...prefix, ...page]),
        accessible_source_ids,
        after: prefix.at(-1)?.version ?? query.after,
        until,
        has_more: true,
        snapshot: {
          source_id: source.source_id,
          source_version: source.version,
          after: page[page.length - 1]!.version,
        },
      };
    }
    const after = (await hasLaterVisibleSource(env, userId, source.source_id, source.version, until))
      ? source.version
      : until;
    return {
      documents: await resolveDocuments(env, userId, [...prefix, ...page]),
      accessible_source_ids,
      after,
      until,
      has_more: after < until,
    };
  }

  const has_more = rows.results.length > query.limit;
  return {
    documents: await resolveDocuments(env, userId, bounded),
    accessible_source_ids,
    after: has_more ? bounded[bounded.length - 1]!.version : until,
    until,
    has_more,
  };
}

function receiptResult(
  row: ReceiptRow | null,
  operation: TaskSyncOperation,
  inputHash: string,
  duplicate: boolean,
): TaskSyncResult | null {
  if (!row) return null;
  const resource = operation.type.split(".")[0] as TaskSyncResource;
  if (
    row.input_hash !== inputHash ||
    row.resource !== resource ||
    row.id !== operation.id ||
    row.source_id !== operation.source_id
  ) {
    throw new TaskSyncError("idempotency_conflict");
  }
  if (row.version === null) throw new Error("task_sync_incomplete_receipt");
  return {
    status: "applied",
    operation_id: operation.operation_id,
    resource,
    id: operation.id,
    version: row.version,
    duplicate,
  };
}

async function current(
  env: Env,
  userId: string,
  resource: TaskSyncResource,
  id: string,
  sourceId: string,
): Promise<TaskSyncDocument | null> {
  const row = await env.DB.prepare("SELECT * FROM task_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3")
    .bind(resource, id, sourceId)
    .first<VersionRow>();
  return row ? document(env, row, userId) : null;
}

async function commit(
  env: Env,
  userId: string,
  operation: TaskSyncOperation,
  hash: string,
  statements: D1PreparedStatement[],
): Promise<void> {
  const resource = operation.type.split(".")[0] as TaskSyncResource;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO task_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version)
      VALUES(?1,?2,?3,?4,?5,?6,?7)`,
    ).bind(userId, operation.operation_id, resource, operation.id, operation.source_id, hash, operation.base_version),
    ...statements,
    env.DB.prepare(
      `UPDATE task_sync_receipts SET version=(SELECT version FROM task_sync_versions WHERE resource=?1 AND id=?2)
      WHERE user_id=?3 AND operation_id=?4`,
    ).bind(resource, operation.id, userId, operation.operation_id),
  ]);
}

export async function applyTaskOperation(
  env: Env,
  userId: string,
  operation: TaskSyncOperation,
): Promise<TaskSyncResult> {
  const resource = operation.type.split(".")[0] as TaskSyncResource;
  const hash = await hashOperation(operation);
  const readReceipt = () =>
    env.DB.prepare(
      "SELECT resource,id,source_id,version,input_hash FROM task_sync_receipts WHERE user_id=?1 AND operation_id=?2",
    )
      .bind(userId, operation.operation_id)
      .first<ReceiptRow>();
  const access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access) throw new TaskSyncError("not_found");
  if (access.type !== "tasks") throw new TaskSyncError("not_tasks");
  if (operation.type === "source.update" && operation.id !== operation.source_id)
    throw new TaskSyncError("invalid_sync_operation");
  if (
    operation.type === "completion.set" &&
    (operation.id !== operation.data.source_key || !operation.id.startsWith(`${operation.source_id}|`))
  ) {
    throw new TaskSyncError("invalid_sync_operation");
  }
  const replay = receiptResult(await readReceipt(), operation, hash, true);
  if (replay) return replay;
  const before = await current(env, userId, resource, operation.id, operation.source_id);
  const mayRestoreCompletion = operation.type === "completion.set" && operation.data.done && before?.deleted;
  if ((before?.version ?? null) !== operation.base_version || (before?.deleted && !mayRestoreCompletion)) {
    return { status: "conflict", operation_id: operation.operation_id, current: before };
  }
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
        throw new TaskSyncError(prepared.error === "not_found" ? "not_found" : "invalid_sync_operation");
      await commit(env, userId, operation, hash, prepared.statements);
    } else if (operation.type === "item.update") {
      const prepared = await prepareSourceItemUpdate(env, userId, operation.source_id, operation.id, operation.data);
      if (!prepared.ok)
        throw new TaskSyncError(prepared.error === "not_found" ? "not_found" : "invalid_sync_operation");
      await commit(env, userId, operation, hash, prepared.statements);
    } else if (operation.type === "item.delete") {
      await commit(env, userId, operation, hash, [
        env.DB.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(operation.id, operation.source_id),
      ]);
    } else if (operation.type === "source.update") {
      const result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (statements) =>
        commit(env, userId, operation, hash, statements),
      );
      if (!result.ok) throw new TaskSyncError(result.error === "not_found" ? "not_found" : "invalid_sync_operation");
    } else {
      if (operation.id !== operation.data.source_key) throw new TaskSyncError("invalid_sync_operation");
      const result = await setCompletion(env.DB, userId, operation.data, (statements) => {
        const ensureTombstone =
          !operation.data.done && before === null
            ? [
                env.DB.prepare("UPDATE task_sync_clock SET version=version+1 WHERE singleton=1"),
                env.DB.prepare(
                  `INSERT INTO task_sync_versions(resource,id,source_id,owner_id,version,deleted)
            VALUES('completion',?1,?2,?3,(SELECT version FROM task_sync_clock),1)`,
                ).bind(operation.id, operation.source_id, access.ownerId),
              ]
            : [];
        return commit(env, userId, operation, hash, [...statements, ...ensureTombstone]);
      });
      if (!result.ok) throw new TaskSyncError("not_found");
    }
  } catch (error) {
    const completed = receiptResult(await readReceipt(), operation, hash, true);
    if (completed) return completed;
    const changed = await current(env, userId, resource, operation.id, operation.source_id);
    if ((changed?.version ?? null) !== operation.base_version)
      return { status: "conflict", operation_id: operation.operation_id, current: changed };
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: source_items.id"))
      throw new TaskSyncError("resource_id_unavailable");
    throw error;
  }
  const done = receiptResult(await readReceipt(), operation, hash, false);
  if (!done) throw new Error("task_sync_missing_receipt");
  return done;
}

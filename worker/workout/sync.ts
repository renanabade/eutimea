import type { Env } from "../env";
import type { SourceItem } from "../../shared/types";
import type {
  WorkoutFlagDocument,
  WorkoutSourceDocument,
  WorkoutSyncDocument,
  WorkoutSyncOperation,
  WorkoutSyncPage,
  WorkoutSyncPull,
  WorkoutSyncResource,
  WorkoutSyncResult,
} from "../../shared/workout/sync";
import { parseKey } from "../../shared/keys";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import { setCompletion } from "../sources/completion";
import { updateSourceCommand } from "../sources/commands";
export type WorkoutSyncErrorCode =
  | "not_found"
  | "not_workout"
  | "idempotency_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "resource_id_unavailable";
export class WorkoutSyncError extends Error {
  constructor(readonly code: WorkoutSyncErrorCode) {
    super(code);
  }
}
type VersionRow = {
  resource: WorkoutSyncResource;
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
type Receipt = {
  resource: WorkoutSyncResource;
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
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function ids(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      "SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1 WHERE s.type='workout' AND (s.user_id=?1 OR m.user_id IS NOT NULL)",
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}
async function document(env: Env, row: VersionRow, viewer: string): Promise<WorkoutSyncDocument | null> {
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
      "SELECT s.*,CASE WHEN s.user_id!=?2 THEN 'member' WHEN EXISTS(SELECT 1 FROM source_members sm WHERE sm.source_id=s.id) THEN 'owner' END shared_role,(SELECT u.display_name FROM users u WHERE u.id=s.user_id) owner_name,(SELECT hide_today FROM user_source_prefs p WHERE p.user_id=?2 AND p.source_id=s.id) hide_today FROM sources s WHERE s.id=?1 AND s.type='workout'",
    )
      .bind(row.id, viewer)
      .first<any>();
    if (!s) return null;
    const cats = await env.DB.prepare("SELECT category_id FROM source_categories WHERE source_id=?1 ORDER BY position")
      .bind(row.id)
      .all<{ category_id: string }>();
    const data: WorkoutSourceDocument = {
      id: s.id,
      user_id: s.user_id,
      type: "workout",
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
  if (row.resource === "completion") {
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
  const separator = row.id.lastIndexOf("|");
  const sourceKey = row.id.slice(0, separator),
    flag = row.id.slice(separator + 1);
  const itemFlag = await env.DB.prepare(
    "SELECT source_key,source_id,flag,value,updated_at,user_id FROM item_flags WHERE source_key=?1 AND flag=?2 AND source_id=?3",
  )
    .bind(sourceKey, flag, row.source_id)
    .first<any>();
  if (!itemFlag) return null;
  const data: WorkoutFlagDocument = { ...itemFlag, value: String(itemFlag.value) };
  return { resource: "flag", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data };
}
export async function pullWorkout(env: Env, userId: string, query: WorkoutSyncPull): Promise<WorkoutSyncPage> {
  const accessible = await ids(env.DB, userId),
    clock = await env.DB.prepare("SELECT version FROM workout_sync_clock WHERE singleton=1").first<{
      version: number;
    }>();
  if (!clock || query.after > (query.until ?? clock.version) || (query.until ?? clock.version) > clock.version)
    throw new WorkoutSyncError("invalid_cursor");
  const until = query.until ?? clock.version,
    rows = await env.DB.prepare(
      "SELECT * FROM workout_sync_versions WHERE version>?1 AND version<=?2 AND ((deleted=1 AND owner_id=?4) OR source_id IN (SELECT value FROM json_each(?5))) ORDER BY version LIMIT ?3",
    )
      .bind(query.after, until, query.limit + 1, userId, JSON.stringify(accessible))
      .all<VersionRow>(),
    bounded = rows.results.slice(0, query.limit),
    documents = await Promise.all(
      bounded
        .filter((row) => (row.deleted && row.owner_id === userId) || accessible.includes(row.source_id))
        .map((row) => document(env, row, userId)),
    );
  return {
    documents: documents.filter((d): d is WorkoutSyncDocument => !!d),
    accessible_source_ids: accessible,
    after: rows.results.length > query.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > query.limit,
  };
}
async function applyWorkoutOperationOnce(
  env: Env,
  userId: string,
  operation: WorkoutSyncOperation,
): Promise<WorkoutSyncResult> {
  const resource = operation.type.split(".")[0] as WorkoutSyncResource,
    inputHash = await hash(operation),
    access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access) throw new WorkoutSyncError("not_found");
  if (access.type !== "workout") throw new WorkoutSyncError("not_workout");
  if (operation.type === "source.update" && operation.id !== operation.source_id)
    throw new WorkoutSyncError("invalid_sync_operation");
  if (operation.type === "completion.set" || operation.type === "flag.set") {
    const key = operation.data.source_key,
      expected = operation.type === "flag.set" ? `${key}|${operation.data.flag}` : key;
    let keySource: string;
    try {
      keySource = parseKey(key).sourceId;
    } catch {
      throw new WorkoutSyncError("invalid_sync_operation");
    }
    if (operation.id !== expected || keySource !== operation.source_id)
      throw new WorkoutSyncError("invalid_sync_operation");
  }
  const receipt = await env.DB.prepare(
    "SELECT resource,id,source_id,version,input_hash FROM workout_sync_receipts WHERE user_id=?1 AND operation_id=?2",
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
      throw new WorkoutSyncError("idempotency_conflict");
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
    "SELECT * FROM workout_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
  )
    .bind(resource, operation.id, operation.source_id)
    .first<VersionRow>();
  if (
    (current?.version ?? null) !== operation.base_version ||
    (current?.deleted && operation.type !== "completion.set" && operation.type !== "flag.set")
  )
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current, userId) : null,
    };
  const commit = async (statements: D1PreparedStatement[]) => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO workout_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5,?6,?7)",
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
        "UPDATE workout_sync_receipts SET version=(SELECT version FROM workout_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3) WHERE user_id=?4 AND operation_id=?5",
      ).bind(resource, operation.id, operation.source_id, userId, operation.operation_id),
    ]);
    const row = await env.DB.prepare("SELECT version FROM workout_sync_receipts WHERE user_id=?1 AND operation_id=?2")
      .bind(userId, operation.operation_id)
      .first<{ version: number | null }>();
    if (row?.version == null) throw new WorkoutSyncError("invalid_sync_operation");
    return row.version;
  };
  let version: number;
  if (operation.type === "item.create") {
    const p = await prepareSourceItemCreateBatch(env, userId, operation.source_id, [operation.data], undefined, [
      operation.id,
    ]);
    if (!p.ok) throw new WorkoutSyncError("invalid_sync_operation");
    version = await commit(p.statements);
  } else if (operation.type === "item.update") {
    const p = await prepareSourceItemUpdate(env, userId, operation.source_id, operation.id, operation.data);
    if (!p.ok) throw new WorkoutSyncError("not_found");
    version = await commit(p.statements);
  } else if (operation.type === "item.delete")
    version = await commit([
      env.DB.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(operation.id, operation.source_id),
    ]);
  else if (operation.type === "source.update") {
    const result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (statements) =>
      commit(statements),
    );
    if (!result.ok) throw new WorkoutSyncError("not_found");
    version = (await env.DB.prepare("SELECT version FROM workout_sync_versions WHERE resource='source' AND id=?1")
      .bind(operation.source_id)
      .first<{ version: number }>())!.version;
  } else if (operation.type === "completion.set") {
    const result = await setCompletion(env.DB, userId, operation.data, (statements) => commit(statements));
    if (!result.ok) throw new WorkoutSyncError("not_found");
    version = (await env.DB.prepare("SELECT version FROM workout_sync_versions WHERE resource='completion' AND id=?1")
      .bind(operation.id)
      .first<{ version: number }>())!.version;
  } else {
    const separator = operation.id.lastIndexOf("|");
    const sourceKey = operation.id.slice(0, separator),
      flag = operation.id.slice(separator + 1);
    const statements =
      operation.data.value === null || operation.data.value === undefined
        ? [
            env.DB.prepare("DELETE FROM item_flags WHERE source_key=?1 AND flag=?2 AND source_id=?3").bind(
              sourceKey,
              flag,
              operation.source_id,
            ),
          ]
        : [
            env.DB.prepare(
              "INSERT INTO item_flags(id,user_id,source_id,source_key,flag,value,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(source_key,flag) DO UPDATE SET value=?6,user_id=?2,source_id=?3,updated_at=?7",
            ).bind(
              crypto.randomUUID(),
              userId,
              operation.source_id,
              operation.data.source_key,
              operation.data.flag,
              operation.data.value,
              new Date().toISOString(),
            ),
          ];
    version = await commit(statements);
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
export async function applyWorkoutOperation(
  env: Env,
  userId: string,
  operation: WorkoutSyncOperation,
): Promise<WorkoutSyncResult> {
  try {
    return await applyWorkoutOperationOnce(env, userId, operation);
  } catch (error) {
    if (!String(error).includes("workout_version_conflict")) throw error;
    const row = await env.DB.prepare("SELECT * FROM workout_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3")
      .bind(operation.type.split(".")[0], operation.id, operation.source_id)
      .first<VersionRow>();
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: row ? await document(env, row, userId) : null,
    };
  }
}

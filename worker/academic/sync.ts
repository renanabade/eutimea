import type { Env } from "../env";
import type { SourceItem } from "../../shared/types";
import type {
  AcademicCompletionDocument,
  AcademicSourceDocument,
  AcademicSyncDocument,
  AcademicSyncOperation,
  AcademicSyncPage,
  AcademicSyncPull,
  AcademicSyncResource,
  AcademicSyncResult,
} from "../../shared/academic/sync";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import { setCompletion } from "../sources/completion";
import { applyPlannerMutations, applyTimetableMutations, updateSourceCommand } from "../sources/commands";
import { parseKey } from "../../shared/keys";

export type AcademicSyncErrorCode =
  | "not_found"
  | "not_academic"
  | "idempotency_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "resource_id_unavailable";
export class AcademicSyncError extends Error {
  constructor(readonly code: AcademicSyncErrorCode) {
    super(code);
  }
}
type VersionRow = {
  resource: AcademicSyncResource;
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
type Receipt = {
  resource: AcademicSyncResource;
  id: string;
  source_id: string;
  version: number | null;
  input_hash: string;
};

const json = (value: string | null) => {
  try {
    return value ? (JSON.parse(value) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
async function hash(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
const resourceOf = (operation: AcademicSyncOperation): AcademicSyncResource =>
  operation.type.startsWith("source.") || operation.type.endsWith(".config")
    ? "source"
    : (operation.type.split(".")[0] as AcademicSyncResource);
const academicTypes = "('planner','timetable')";

async function accessibleSourceIds(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      `SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1 WHERE s.type IN ${academicTypes} AND (s.user_id=?1 OR m.user_id IS NOT NULL)`,
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}

async function document(env: Env, row: VersionRow, viewer: string): Promise<AcademicSyncDocument | null> {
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
    const source = await env.DB.prepare(
      `SELECT s.*, CASE WHEN s.user_id!=?2 THEN 'member' WHEN EXISTS(SELECT 1 FROM source_members sm WHERE sm.source_id=s.id) THEN 'owner' END shared_role, (SELECT u.display_name FROM users u WHERE u.id=s.user_id) owner_name, (SELECT hide_today FROM user_source_prefs p WHERE p.user_id=?2 AND p.source_id=s.id) hide_today FROM sources s WHERE s.id=?1 AND s.type IN ${academicTypes}`,
    )
      .bind(row.id, viewer)
      .first<any>();
    if (!source) return null;
    const categories = await env.DB.prepare(
      "SELECT category_id FROM source_categories WHERE source_id=?1 ORDER BY position",
    )
      .bind(row.id)
      .all<{ category_id: string }>();
    const data: AcademicSourceDocument = {
      id: source.id,
      user_id: source.user_id,
      type: source.type,
      title: await decryptTitle(env.DB, env, "sources", source),
      icon: source.icon,
      color: source.color,
      config: await decorateSourceConfigForClient(env.DB, env, "sources", source, json(source.config_json)),
      config_version: source.config_version,
      position: source.position,
      hidden: source.hidden === 1,
      archived_at: source.archived_at ?? null,
      category_ids: categories.results.map((category) => category.category_id),
      scenario_id: source.scenario_id ?? null,
      ...(source.shared_role ? { shared_role: source.shared_role } : {}),
      ...(source.shared_role === "member" ? { owner_name: source.owner_name ?? null } : {}),
      ...(source.hide_today ? { hide_today: true } : {}),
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
      assignee_id: item.assignee_id ?? null,
    };
    return { resource: "item", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data };
  }
  const completion = await env.DB.prepare(
    "SELECT source_key,source_id,done,completed_at,updated_at,user_id FROM completion_log WHERE source_key=?1 AND source_id=?2",
  )
    .bind(row.id, row.source_id)
    .first<AcademicCompletionDocument>();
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

export async function pullAcademic(env: Env, userId: string, query: AcademicSyncPull): Promise<AcademicSyncPage> {
  const accessible = await accessibleSourceIds(env.DB, userId);
  const clock = await env.DB.prepare("SELECT version FROM academic_sync_clock WHERE singleton=1").first<{
    version: number;
  }>();
  if (!clock || query.after > (query.until ?? clock.version) || (query.until ?? clock.version) > clock.version)
    throw new AcademicSyncError("invalid_cursor");
  const until = query.until ?? clock.version;
  const rows = await env.DB.prepare(
    "SELECT * FROM academic_sync_versions WHERE version>?1 AND version<=?2 AND (owner_id=?4 OR source_id IN (SELECT value FROM json_each(?5))) ORDER BY version LIMIT ?3",
  )
    .bind(query.after, until, query.limit + 1, userId, JSON.stringify(accessible))
    .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit);
  const documents = await Promise.all(
    bounded
      .filter((row) => row.owner_id === userId || accessible.includes(row.source_id))
      .map((row) => document(env, row, userId)),
  );
  return {
    documents: documents.filter((entry): entry is AcademicSyncDocument => !!entry),
    accessible_source_ids: accessible,
    after: rows.results.length > query.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > query.limit,
  };
}

export async function applyAcademicOperation(
  env: Env,
  userId: string,
  operation: AcademicSyncOperation,
): Promise<AcademicSyncResult> {
  const resource = resourceOf(operation);
  const inputHash = await hash(operation);
  const access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access) throw new AcademicSyncError("not_found");
  if (access.type !== "planner" && access.type !== "timetable") throw new AcademicSyncError("not_academic");
  if (operation.type === "source.update" && operation.id !== operation.source_id)
    throw new AcademicSyncError("invalid_sync_operation");
  if (
    (operation.type === "source.update" ||
      operation.type === "planner.config" ||
      operation.type === "timetable.config") &&
    access.role !== "owner"
  )
    throw new AcademicSyncError("not_found");
  if (operation.type === "planner.config" && access.type !== "planner") throw new AcademicSyncError("not_academic");
  if (operation.type === "timetable.config" && access.type !== "timetable") throw new AcademicSyncError("not_academic");
  if (operation.type === "completion.set") {
    try {
      const parsed = parseKey(operation.data.source_key);
      if (
        parsed.sourceId !== operation.source_id ||
        parsed.itemKey === undefined ||
        operation.id !== operation.data.source_key
      )
        throw new Error();
    } catch {
      throw new AcademicSyncError("invalid_sync_operation");
    }
  }

  const receipt = await env.DB.prepare(
    "SELECT resource,id,source_id,version,input_hash FROM academic_sync_receipts WHERE user_id=?1 AND operation_id=?2",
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
      throw new AcademicSyncError("idempotency_conflict");
    const configVersion =
      resource === "source"
        ? await env.DB.prepare("SELECT config_version FROM sources WHERE id=?1 AND type IN ('planner','timetable')")
            .bind(operation.source_id)
            .first<{ config_version: number }>()
            .then((row) => row?.config_version)
        : undefined;
    return {
      status: "applied",
      operation_id: operation.operation_id,
      resource,
      id: operation.id,
      version: receipt.version!,
      ...(configVersion === undefined ? {} : { config_version: configVersion }),
      duplicate: true,
    };
  }

  const current = await env.DB.prepare(
    "SELECT * FROM academic_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
  )
    .bind(resource, operation.id, operation.source_id)
    .first<VersionRow>();
  const source =
    resource === "source"
      ? await env.DB.prepare(`SELECT config_version FROM sources WHERE id=?1 AND type IN ${academicTypes}`)
          .bind(operation.source_id)
          .first<{ config_version: number }>()
      : null;
  const expected = operation.base_version;
  const isConfig =
    operation.type === "source.update" || operation.type === "planner.config" || operation.type === "timetable.config";
  const expectedCurrent = isConfig ? (source?.config_version ?? null) : (current?.version ?? null);
  if (expectedCurrent !== expected || (current?.deleted && operation.type !== "completion.set"))
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current, userId) : null,
    };

  const receiptInsert = env.DB.prepare(
    "INSERT INTO academic_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5,?6,?7)",
  ).bind(userId, operation.operation_id, resource, operation.id, operation.source_id, inputHash, expected);
  const configConflict = async (): Promise<AcademicSyncResult> => {
    const latest = await env.DB.prepare(
      "SELECT * FROM academic_sync_versions WHERE resource='source' AND id=?1 AND source_id=?1",
    )
      .bind(operation.source_id)
      .first<VersionRow>();
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: latest ? await document(env, latest, userId) : null,
    };
  };
  const commit = async (statements: D1PreparedStatement[]) => {
    try {
      await env.DB.batch([receiptInsert, ...statements]);
    } catch (error) {
      if (String(error).includes("academic_")) return null;
      throw error;
    }
    const row = await env.DB.prepare(
      "SELECT version FROM academic_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
    )
      .bind(resource, operation.id, operation.source_id)
      .first<{ version: number }>();
    if (!row) return null;
    await env.DB.prepare("UPDATE academic_sync_receipts SET version=?1 WHERE user_id=?2 AND operation_id=?3")
      .bind(row.version, userId, operation.operation_id)
      .run();
    return row.version;
  };

  let version: number | null = null;
  let configVersion: number | undefined;
  if (operation.type === "source.update") {
    let result;
    try {
      result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (statements) =>
        env.DB.batch([
          receiptInsert,
          ...statements,
          env.DB.prepare(
            "UPDATE sources SET config_version=config_version+1 WHERE id=?1 AND type IN ('planner','timetable')",
          ).bind(operation.source_id),
        ]),
      );
    } catch (error) {
      if (String(error).includes("academic_config_conflict")) return configConflict();
      throw error;
    }
    if (!result.ok) {
      if (result.error === "not_found") throw new AcademicSyncError("not_found");
      throw new AcademicSyncError("invalid_sync_operation");
    }
    version = await env.DB.prepare("SELECT version FROM academic_sync_versions WHERE resource='source' AND id=?1")
      .bind(operation.source_id)
      .first<{ version: number }>()
      .then((row) => row?.version ?? null);
    configVersion = await env.DB.prepare(
      "SELECT config_version FROM sources WHERE id=?1 AND type IN ('planner','timetable')",
    )
      .bind(operation.source_id)
      .first<{ config_version: number }>()
      .then((row) => row?.config_version);
  } else if (operation.type === "item.create") {
    const prepared = await prepareSourceItemCreateBatch(env, userId, operation.source_id, [operation.data], undefined, [
      operation.id,
    ]);
    if (!prepared.ok) throw new AcademicSyncError("invalid_sync_operation");
    version = await commit(prepared.statements);
  } else if (operation.type === "item.update") {
    const prepared = await prepareSourceItemUpdate(env, userId, operation.source_id, operation.id, operation.data);
    if (!prepared.ok) throw new AcademicSyncError("not_found");
    version = await commit(prepared.statements);
  } else if (operation.type === "item.delete") {
    version = await commit([
      env.DB.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(operation.id, operation.source_id),
    ]);
  } else if (operation.type === "completion.set") {
    const result = await setCompletion(env.DB, userId, operation.data, (statements) => commit(statements));
    if (!result.ok) throw new AcademicSyncError("not_found");
    version = await env.DB.prepare(
      "SELECT version FROM academic_sync_versions WHERE resource='completion' AND id=?1 AND source_id=?2",
    )
      .bind(operation.id, operation.source_id)
      .first<{ version: number }>()
      .then((row) => row?.version ?? null);
  } else if (operation.type === "planner.config") {
    const beforeWrite = async () => ({
      ok: true as const,
      statements: [
        env.DB.prepare(
          "INSERT INTO academic_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) SELECT ?1,?2,'source',?3,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM sources WHERE id=?3 AND type IN ('planner','timetable') AND config_version=?5)",
        ).bind(userId, operation.operation_id, operation.source_id, inputHash, operation.base_version),
      ],
    });
    let result;
    try {
      result = await applyPlannerMutations(
        env,
        userId,
        operation.source_id,
        operation.data.mutations,
        beforeWrite,
        operation.base_version,
      );
    } catch (error) {
      if (String(error).includes("academic_config_conflict")) return configConflict();
      throw error;
    }
    if (!result.ok) {
      if (result.error === "not_found") throw new AcademicSyncError("not_found");
      return configConflict();
    }
    version = await env.DB.prepare("SELECT version FROM academic_sync_versions WHERE resource='source' AND id=?1")
      .bind(operation.source_id)
      .first<{ version: number }>()
      .then((row) => row?.version ?? null);
    configVersion = await env.DB.prepare(
      "SELECT config_version FROM sources WHERE id=?1 AND type IN ('planner','timetable')",
    )
      .bind(operation.source_id)
      .first<{ config_version: number }>()
      .then((row) => row?.config_version);
  } else if (operation.type === "timetable.config") {
    const beforeWrite = async () => ({
      ok: true as const,
      statements: [
        env.DB.prepare(
          "INSERT INTO academic_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) SELECT ?1,?2,'source',?3,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM sources WHERE id=?3 AND type IN ('planner','timetable') AND config_version=?5)",
        ).bind(userId, operation.operation_id, operation.source_id, inputHash, operation.base_version),
      ],
    });
    let result;
    try {
      result = await applyTimetableMutations(
        env,
        userId,
        operation.source_id,
        operation.data.mutations,
        beforeWrite,
        operation.base_version,
      );
    } catch (error) {
      if (String(error).includes("academic_config_conflict")) return configConflict();
      throw error;
    }
    if (!result.ok) {
      if (result.error === "not_found") throw new AcademicSyncError("not_found");
      return configConflict();
    }
    version = await env.DB.prepare("SELECT version FROM academic_sync_versions WHERE resource='source' AND id=?1")
      .bind(operation.source_id)
      .first<{ version: number }>()
      .then((row) => row?.version ?? null);
    configVersion = await env.DB.prepare(
      "SELECT config_version FROM sources WHERE id=?1 AND type IN ('planner','timetable')",
    )
      .bind(operation.source_id)
      .first<{ config_version: number }>()
      .then((row) => row?.config_version);
  } else {
    throw new AcademicSyncError("invalid_sync_operation");
  }
  if (version === null)
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current, userId) : null,
    };
  return {
    status: "applied",
    operation_id: operation.operation_id,
    resource,
    id: operation.id,
    version,
    ...(configVersion === undefined ? {} : { config_version: configVersion }),
    duplicate: false,
  };
}

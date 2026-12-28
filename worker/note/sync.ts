import type { Env } from "../env";
import type { SourceItem } from "../../shared/types";
import type {
  NoteSyncDocument,
  NoteSyncOperation,
  NoteSyncPage,
  NoteSyncPull,
  NoteSyncResult,
} from "../../shared/note/sync";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import { updateSourceCommand } from "../sources/commands";

export class NoteSyncError extends Error {
  constructor(readonly code: "not_found" | "invalid_cursor" | "idempotency_conflict" | "invalid_sync_operation") {
    super(code);
  }
}

type VersionRow = {
  resource: "source" | "item";
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
const json = (value: string | null) => {
  try {
    return value ? (JSON.parse(value) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const resourceOf = (op: NoteSyncOperation) => (op.type.startsWith("source.") ? "source" : "item");

async function hash(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function accessible(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      "SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1 WHERE s.type='note' AND (s.user_id=?1 OR m.user_id IS NOT NULL)",
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}

async function document(env: Env, row: VersionRow): Promise<NoteSyncDocument | null> {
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
    const source = await env.DB.prepare("SELECT * FROM sources WHERE id=?1 AND type='note'").bind(row.id).first<any>();
    if (!source) return null;
    const categories = await env.DB.prepare(
      "SELECT category_id FROM source_categories WHERE source_id=?1 ORDER BY position",
    )
      .bind(row.id)
      .all<{ category_id: string }>();
    return {
      resource: "source",
      id: row.id,
      source_id: row.id,
      version: row.version,
      deleted: false,
      data: {
        id: source.id,
        user_id: source.user_id,
        type: "note",
        title: await decryptTitle(env.DB, env, "sources", source),
        icon: source.icon,
        color: source.color,
        config: await decorateSourceConfigForClient(env.DB, env, "sources", source, json(source.config_json)),
        config_version: source.config_version,
        position: source.position,
        hidden: source.hidden === 1,
        archived_at: source.archived_at ?? null,
        category_ids: categories.results.map((entry) => entry.category_id),
        scenario_id: source.scenario_id ?? null,
      },
    };
  }
  const item = await env.DB.prepare("SELECT * FROM source_items WHERE id=?1 AND source_id=?2")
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

export async function pullNote(env: Env, userId: string, query: NoteSyncPull): Promise<NoteSyncPage> {
  const ids = await accessible(env.DB, userId);
  const clock = await env.DB.prepare("SELECT version FROM note_sync_clock WHERE singleton=1").first<{
    version: number;
  }>();
  const until = query.until ?? clock?.version ?? 0;
  if (!clock || query.after > until || until > clock.version) throw new NoteSyncError("invalid_cursor");
  const rows = await env.DB.prepare(
    "SELECT * FROM note_sync_versions WHERE version>?1 AND version<=?2 AND (owner_id=?4 OR source_id IN (SELECT value FROM json_each(?5))) ORDER BY version LIMIT ?3",
  )
    .bind(query.after, until, query.limit + 1, userId, JSON.stringify(ids))
    .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit);
  const documents = await Promise.all(
    bounded.filter((row) => row.owner_id === userId || ids.includes(row.source_id)).map((row) => document(env, row)),
  );
  return {
    documents: documents.filter((entry): entry is NoteSyncDocument => !!entry),
    accessible_source_ids: ids,
    after: rows.results.length > query.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > query.limit,
  };
}

async function applyNoteOperationOnce(env: Env, userId: string, operation: NoteSyncOperation): Promise<NoteSyncResult> {
  const resource = resourceOf(operation);
  const access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access || access.type !== "note" || (operation.type === "source.update" && access.role !== "owner"))
    throw new NoteSyncError("not_found");
  const inputHash = await hash(operation);
  const receipt = await env.DB.prepare(
    "SELECT resource,id,source_id,version,input_hash FROM note_sync_receipts WHERE user_id=?1 AND operation_id=?2",
  )
    .bind(userId, operation.operation_id)
    .first<any>();
  if (receipt) {
    if (
      receipt.input_hash !== inputHash ||
      receipt.resource !== resource ||
      receipt.id !== operation.id ||
      receipt.source_id !== operation.source_id
    )
      throw new NoteSyncError("idempotency_conflict");
    const configVersion =
      resource === "source"
        ? await env.DB.prepare("SELECT config_version FROM sources WHERE id=?1 AND type='note'")
            .bind(operation.source_id)
            .first<{ config_version: number }>()
            .then((row) => row?.config_version)
        : undefined;
    return {
      status: "applied",
      operation_id: operation.operation_id,
      resource,
      id: operation.id,
      version: receipt.version,
      ...(configVersion === undefined ? {} : { config_version: configVersion }),
      duplicate: true,
    };
  }
  const current = await env.DB.prepare("SELECT * FROM note_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3")
    .bind(resource, operation.id, operation.source_id)
    .first<VersionRow>();
  const source =
    resource === "source"
      ? await env.DB.prepare("SELECT config_version FROM sources WHERE id=?1 AND type='note'")
          .bind(operation.source_id)
          .first<{ config_version: number }>()
      : null;
  const expected = operation.base_version;
  const expectedCurrent = resource === "source" ? (source?.config_version ?? null) : (current?.version ?? null);
  if (expectedCurrent !== expected || current?.deleted)
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current) : null,
    };
  const receiptInsert = env.DB.prepare(
    "INSERT INTO note_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5,?6,?7)",
  ).bind(userId, operation.operation_id, resource, operation.id, operation.source_id, inputHash, expected);
  let configVersion: number | undefined;
  if (operation.type === "source.update") {
    let result;
    try {
      result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (writes) =>
        env.DB.batch([
          receiptInsert,
          ...writes,
          env.DB.prepare("UPDATE sources SET config_version=config_version+1 WHERE id=?1 AND type='note'").bind(
            operation.source_id,
          ),
        ]),
      );
    } catch (error) {
      if (String(error).includes("note_config_conflict")) {
        const latest = await env.DB.prepare(
          "SELECT * FROM note_sync_versions WHERE resource='source' AND id=?1 AND source_id=?1",
        )
          .bind(operation.source_id)
          .first<VersionRow>();
        return {
          status: "conflict",
          operation_id: operation.operation_id,
          current: latest ? await document(env, latest) : null,
        };
      }
      throw error;
    }
    if (!result.ok) throw new NoteSyncError("invalid_sync_operation");
    configVersion = await env.DB.prepare("SELECT config_version FROM sources WHERE id=?1 AND type='note'")
      .bind(operation.source_id)
      .first<{ config_version: number }>()
      .then((row) => row?.config_version);
  } else if (operation.type === "item.create") {
    const prepared = await prepareSourceItemCreateBatch(env, userId, operation.source_id, [operation.data], undefined, [
      operation.id,
    ]);
    if (!prepared.ok) throw new NoteSyncError("invalid_sync_operation");
    await env.DB.batch([receiptInsert, ...prepared.statements]);
  } else if (operation.type === "item.update") {
    const prepared = await prepareSourceItemUpdate(env, userId, operation.source_id, operation.id, operation.data);
    if (!prepared.ok) throw new NoteSyncError("not_found");
    await env.DB.batch([receiptInsert, ...prepared.statements]);
  } else {
    await env.DB.batch([
      receiptInsert,
      env.DB.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(operation.id, operation.source_id),
    ]);
  }
  const row = await env.DB.prepare(
    "SELECT version FROM note_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
  )
    .bind(resource, operation.id, operation.source_id)
    .first<{ version: number }>();
  if (!row)
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current) : null,
    };
  await env.DB.prepare("UPDATE note_sync_receipts SET version=?1 WHERE user_id=?2 AND operation_id=?3")
    .bind(row.version, userId, operation.operation_id)
    .run();
  return {
    status: "applied",
    operation_id: operation.operation_id,
    resource,
    id: operation.id,
    version: row.version,
    ...(configVersion === undefined ? {} : { config_version: configVersion }),
    duplicate: false,
  };
}

/**
 * The comparison trigger aborts the batch when another write got in between reading the version and the commit;
 * that is a conflict, not a 500 error. The whole batch is rolled back, so just return the current one.
 */
export async function applyNoteOperation(
  env: Env,
  userId: string,
  operation: NoteSyncOperation,
): Promise<NoteSyncResult> {
  try {
    return await applyNoteOperationOnce(env, userId, operation);
  } catch (error) {
    if (!String(error).includes("note_version_conflict")) throw error;
    const row = await env.DB.prepare("SELECT * FROM note_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3")
      .bind(resourceOf(operation), operation.id, operation.source_id)
      .first<VersionRow>();
    return { status: "conflict", operation_id: operation.operation_id, current: row ? await document(env, row) : null };
  }
}

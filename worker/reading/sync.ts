import type { Env } from "../env";
import type { SourceItem } from "../../shared/types";
import type {
  ReadingSourceDocument,
  ReadingSyncDocument,
  ReadingSyncOperation,
  ReadingSyncPage,
  ReadingSyncPull,
  ReadingSyncResource,
  ReadingSyncResult,
} from "../../shared/reading/sync";
import { parseKey } from "../../shared/keys";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import { setCompletion } from "../sources/completion";
import { updateSourceCommand } from "../sources/commands";
export type ReadingSyncErrorCode =
  | "not_found"
  | "not_reading"
  | "idempotency_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "resource_id_unavailable";
export class ReadingSyncError extends Error {
  constructor(readonly code: ReadingSyncErrorCode) {
    super(code);
  }
}
type VersionRow = {
  resource: ReadingSyncResource;
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
type Receipt = {
  resource: ReadingSyncResource;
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
      "SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1 WHERE s.type='reading_list' AND (s.user_id=?1 OR m.user_id IS NOT NULL)",
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}
async function document(env: Env, row: VersionRow, viewer: string): Promise<ReadingSyncDocument | null> {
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
      "SELECT s.*,CASE WHEN s.user_id!=?2 THEN 'member' WHEN EXISTS(SELECT 1 FROM source_members sm WHERE sm.source_id=s.id) THEN 'owner' END shared_role,(SELECT u.display_name FROM users u WHERE u.id=s.user_id) owner_name,(SELECT hide_today FROM user_source_prefs p WHERE p.user_id=?2 AND p.source_id=s.id) hide_today FROM sources s WHERE s.id=?1 AND s.type='reading_list'",
    )
      .bind(row.id, viewer)
      .first<any>();
    if (!s) return null;
    const cats = await env.DB.prepare("SELECT category_id FROM source_categories WHERE source_id=?1 ORDER BY position")
      .bind(row.id)
      .all<{ category_id: string }>();
    const data: ReadingSourceDocument = {
      id: s.id,
      user_id: s.user_id,
      type: "reading_list",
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
  if (row.resource === "track") {
    const track = await env.DB.prepare("SELECT * FROM reading_tracks WHERE id=?1 AND user_id=?2")
      .bind(row.id, viewer)
      .first<any>();
    return track
      ? { resource: "track", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data: track }
      : null;
  }
  if (row.resource === "daily") {
    const [trackId, localDate] = row.id.split("|");
    const daily = await env.DB.prepare(
      "SELECT * FROM reading_daily_entries WHERE track_id=?1 AND local_date=?2 AND user_id=?3",
    )
      .bind(trackId, localDate, viewer)
      .first<any>();
    return daily
      ? { resource: "daily", id: row.id, source_id: row.source_id, version: row.version, deleted: false, data: daily }
      : null;
  }
  const f = await env.DB.prepare(
    "SELECT source_key,source_id,flag,value,updated_at,user_id FROM item_flags WHERE source_key=?1 AND source_id=?2 AND flag='highlight'",
  )
    .bind(row.id, row.source_id)
    .first<any>();
  return f?.value == null
    ? null
    : {
        resource: "flag",
        id: row.id,
        source_id: row.source_id,
        version: row.version,
        deleted: false,
        data: { ...f, flag: "highlight" },
      };
}
export async function pullReading(env: Env, userId: string, query: ReadingSyncPull): Promise<ReadingSyncPage> {
  const accessible = await ids(env.DB, userId),
    clock = await env.DB.prepare("SELECT version FROM reading_sync_clock WHERE singleton=1").first<{
      version: number;
    }>();
  if (!clock || query.after > (query.until ?? clock.version) || (query.until ?? clock.version) > clock.version)
    throw new ReadingSyncError("invalid_cursor");
  const until = query.until ?? clock.version,
    rows = await env.DB.prepare(
      "SELECT * FROM (SELECT * FROM reading_sync_versions UNION ALL SELECT * FROM reading_track_sync_versions) WHERE version>?1 AND version<=?2 AND CASE WHEN resource IN ('track','daily') THEN owner_id=?4 ELSE ((deleted=1 AND owner_id=?4) OR source_id IN (SELECT value FROM json_each(?5))) END ORDER BY version LIMIT ?3",
    )
      .bind(query.after, until, query.limit + 1, userId, JSON.stringify(accessible))
      .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit),
    documents = await Promise.all(
      bounded
        .filter((row) =>
          row.resource === "track" || row.resource === "daily"
            ? row.owner_id === userId
            : (row.deleted && row.owner_id === userId) || accessible.includes(row.source_id),
        )
        .map((row) => document(env, row, userId)),
    );
  return {
    documents: documents.filter((d): d is ReadingSyncDocument => !!d),
    accessible_source_ids: accessible,
    after: rows.results.length > query.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > query.limit,
  };
}
async function applyReadingOperationOnce(
  env: Env,
  userId: string,
  operation: ReadingSyncOperation,
): Promise<ReadingSyncResult> {
  const resource = operation.type.split(".")[0] as ReadingSyncResource,
    inputHash = await hash(operation),
    access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access) throw new ReadingSyncError("not_found");
  if (access.type !== "reading_list") throw new ReadingSyncError("not_reading");
  if (operation.type === "source.update" && operation.id !== operation.source_id)
    throw new ReadingSyncError("invalid_sync_operation");
  if (
    (operation.type === "completion.set" || operation.type === "flag.set") &&
    operation.id !== operation.data.source_key
  )
    throw new ReadingSyncError("invalid_sync_operation");
  if (operation.type === "completion.set" || operation.type === "flag.set") {
    try {
      const parsed = parseKey(operation.id);
      if (parsed.sourceId !== operation.source_id || parsed.occurrenceKey !== parsed.itemKey) throw new Error();
    } catch {
      throw new ReadingSyncError("invalid_sync_operation");
    }
  }
  const receipt = await env.DB.prepare(
    "SELECT resource,id,source_id,version,input_hash FROM reading_sync_receipts WHERE user_id=?1 AND operation_id=?2",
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
      throw new ReadingSyncError("idempotency_conflict");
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
    "SELECT * FROM (SELECT * FROM reading_sync_versions UNION ALL SELECT * FROM reading_track_sync_versions) WHERE resource=?1 AND id=?2 AND source_id=?3",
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
        "INSERT INTO reading_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5,?6,?7)",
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
        "UPDATE reading_sync_receipts SET version=(SELECT version FROM (SELECT * FROM reading_sync_versions UNION ALL SELECT * FROM reading_track_sync_versions) WHERE resource=?1 AND id=?2 AND source_id=?3) WHERE user_id=?4 AND operation_id=?5",
      ).bind(resource, operation.id, operation.source_id, userId, operation.operation_id),
    ]);
    const row = await env.DB.prepare("SELECT version FROM reading_sync_receipts WHERE user_id=?1 AND operation_id=?2")
      .bind(userId, operation.operation_id)
      .first<{ version: number | null }>();
    if (row?.version == null) throw new ReadingSyncError("invalid_sync_operation");
    return row.version;
  };
  let version: number;
  if (operation.type === "item.create") {
    const prepared = await prepareSourceItemCreateBatch(env, userId, operation.source_id, [operation.data], undefined, [
      operation.id,
    ]);
    if (!prepared.ok) throw new ReadingSyncError("invalid_sync_operation");
    version = await commit(prepared.statements);
  } else if (operation.type === "item.update") {
    const prepared = await prepareSourceItemUpdate(env, userId, operation.source_id, operation.id, operation.data);
    if (!prepared.ok) throw new ReadingSyncError("not_found");
    version = await commit(prepared.statements);
  } else if (operation.type === "item.delete")
    version = await commit([
      env.DB.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(operation.id, operation.source_id),
    ]);
  else if (operation.type === "source.update") {
    const result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (statements) =>
      commit(statements),
    );
    if (!result.ok) throw new ReadingSyncError("not_found");
    version = (await env.DB.prepare("SELECT version FROM reading_sync_versions WHERE resource='source' AND id=?1")
      .bind(operation.source_id)
      .first<{ version: number }>())!.version;
  } else if (operation.type === "completion.set") {
    const result = await setCompletion(env.DB, userId, operation.data, (statements) => commit(statements));
    if (!result.ok) throw new ReadingSyncError("not_found");
    version = (await env.DB.prepare("SELECT version FROM reading_sync_versions WHERE resource='completion' AND id=?1")
      .bind(operation.id)
      .first<{ version: number }>())!.version;
  } else if (operation.type === "flag.set") {
    const result = await setReadingFlag(env.DB, userId, operation.data, (statements) => commit(statements));
    if (!result.ok) throw new ReadingSyncError("not_found");
    version = (await env.DB.prepare("SELECT version FROM reading_sync_versions WHERE resource='flag' AND id=?1")
      .bind(operation.id)
      .first<{ version: number }>())!.version;
  } else if (operation.type === "track.create") {
    const item = await env.DB.prepare("SELECT id FROM source_items WHERE id=?1 AND source_id=?2")
      .bind(operation.data.item_id, operation.source_id)
      .first();
    if (!item) throw new ReadingSyncError("not_found");
    const now = new Date().toISOString();
    version = await commit([
      env.DB.prepare(
        "INSERT INTO reading_tracks(id,user_id,source_id,item_id,status,progress_page,progress_percent,started_at,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8,?8)",
      ).bind(
        operation.id,
        userId,
        operation.source_id,
        operation.data.item_id,
        operation.data.status,
        operation.data.page ?? null,
        operation.data.percent ?? null,
        now,
      ),
    ]);
  } else if (operation.type === "track.update") {
    const row = await env.DB.prepare("SELECT * FROM reading_tracks WHERE id=?1 AND user_id=?2 AND source_id=?3")
      .bind(operation.id, userId, operation.source_id)
      .first<any>();
    if (!row || row.status === "finished") throw new ReadingSyncError("not_found");
    const now = new Date().toISOString(),
      finished = operation.data.finish ? now : row.finished_at,
      status = operation.data.finish ? "finished" : (operation.data.status ?? row.status);
    version = await commit([
      env.DB.prepare(
        "UPDATE reading_tracks SET status=?1,progress_page=?2,progress_percent=?3,finished_at=?4,updated_at=?5 WHERE id=?6 AND user_id=?7",
      ).bind(
        status,
        operation.data.page === undefined ? row.progress_page : operation.data.page,
        operation.data.percent === undefined ? row.progress_percent : operation.data.percent,
        finished,
        now,
        operation.id,
        userId,
      ),
    ]);
  } else {
    const track = await env.DB.prepare(
      "SELECT source_id,progress_page,progress_percent FROM reading_tracks WHERE id=?1 AND user_id=?2",
    )
      .bind(operation.data.track_id, userId)
      .first<{ source_id: string; progress_page: number | null; progress_percent: number | null }>();
    if (
      !track ||
      track.source_id !== operation.source_id ||
      operation.id !== `${operation.data.track_id}|${operation.data.local_date}`
    )
      throw new ReadingSyncError("not_found");
    const existing = await env.DB.prepare(
        "SELECT page,percent FROM reading_daily_entries WHERE user_id=?1 AND track_id=?2 AND local_date=?3",
      )
        .bind(userId, operation.data.track_id, operation.data.local_date)
        .first<{ page: number | null; percent: number | null }>(),
      page = operation.data.page === undefined ? (existing?.page ?? track.progress_page) : operation.data.page,
      percent =
        operation.data.percent === undefined ? (existing?.percent ?? track.progress_percent) : operation.data.percent,
      now = new Date().toISOString();
    version = await commit([
      env.DB.prepare(
        "INSERT INTO reading_daily_entries(user_id,track_id,local_date,page,percent,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?6) ON CONFLICT(user_id,track_id,local_date) DO UPDATE SET page=excluded.page,percent=excluded.percent,updated_at=excluded.updated_at",
      ).bind(userId, operation.data.track_id, operation.data.local_date, page, percent, now),
      env.DB.prepare(
        "UPDATE reading_tracks SET progress_page=?1,progress_percent=?2,updated_at=?3 WHERE id=?4 AND user_id=?5",
      ).bind(page, percent, now, operation.data.track_id, userId),
    ]);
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
async function setReadingFlag(
  db: D1Database,
  userId: string,
  input: { source_key: string; flag: "highlight"; value: string | null },
  commit: (statements: D1PreparedStatement[]) => Promise<number>,
) {
  let sourceId: string;
  try {
    sourceId = parseKey(input.source_key).sourceId;
  } catch {
    return { ok: false as const };
  }
  const access = await sourceAccess(db, sourceId, userId);
  if (!access) return { ok: false as const };
  const now = new Date().toISOString();
  const statements =
    input.value === null
      ? [
          db
            .prepare("DELETE FROM item_flags WHERE source_key=?1 AND source_id=?2 AND flag='highlight'")
            .bind(input.source_key, sourceId),
        ]
      : [
          db
            .prepare(
              "INSERT INTO item_flags(id,user_id,source_id,source_key,flag,value,updated_at) VALUES(?1,?2,?3,?4,'highlight',?5,?6) ON CONFLICT(source_key,flag) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,user_id=excluded.user_id",
            )
            .bind(crypto.randomUUID(), userId, sourceId, input.source_key, input.value, now),
        ];
  await commit(statements);
  return { ok: true as const };
}

/**
 * The comparison trigger aborts the batch when another write got in between reading the version and the commit;
 * that is a conflict, not a 500 error. The whole batch is rolled back, so just return the current one.
 */
export async function applyReadingOperation(
  env: Env,
  userId: string,
  operation: ReadingSyncOperation,
): Promise<ReadingSyncResult> {
  try {
    return await applyReadingOperationOnce(env, userId, operation);
  } catch (error) {
    if (!String(error).includes("reading_version_conflict")) throw error;
    const row = await env.DB.prepare(
      "SELECT * FROM (SELECT * FROM reading_sync_versions UNION ALL SELECT * FROM reading_track_sync_versions) WHERE resource=?1 AND id=?2 AND source_id=?3",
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

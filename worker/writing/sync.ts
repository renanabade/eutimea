import type { Env } from "../env";
import type {
  WritingSyncDocument,
  WritingSyncOperation,
  WritingSyncPage,
  WritingSyncPull,
  WritingSyncResult,
} from "../../shared/writing/sync";
import { noteAccess, noteAccessQuery } from "../lib/access";
import { encryptField, getOrCreateDek } from "../lib/contentCrypto";
import { isValidParent, toNotePage, wouldCycle, type NotePageRow } from "../routes/writing";
import { LIMITS } from "../../shared/limits";
import { creditWritingDay, writesBody } from "./days";

export class WritingSyncError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "forbidden"
      | "invalid_cursor"
      | "idempotency_conflict"
      | "invalid_sync_operation"
      | "resource_id_unavailable",
  ) {
    super(code);
  }
}
type VersionRow = { id: string; owner_id: string; version: number; deleted: number };
const hash = async (value: unknown) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

async function accessState(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      `WITH RECURSIVE visible(id) AS (
    SELECT id FROM note_pages WHERE user_id=?1 UNION SELECT note_page_id FROM note_page_members WHERE user_id=?1
    UNION SELECT p.id FROM note_pages p JOIN visible v ON p.parent_id=v.id
  ) SELECT DISTINCT id FROM visible`,
    )
    .bind(userId)
    .all<{ id: string }>();
  return { ids: rows.results.map((row) => row.id) };
}

async function document(env: Env, userId: string, row: VersionRow): Promise<WritingSyncDocument | null> {
  // Deleted pages no longer have an ancestry/membership: only their owner sees the tombstone.
  if (row.deleted)
    return row.owner_id === userId
      ? { resource: "page", id: row.id, version: row.version, deleted: true, data: null }
      : null;
  const page = await env.DB.prepare(
    noteAccessQuery(`np.*,
    EXISTS(SELECT 1 FROM note_page_members WHERE note_page_id=np.id AND user_id=?2) AS shared_root`),
  )
    .bind(row.id, userId)
    .first<NotePageRow & { shared_root: number }>();
  if (!page) return null;
  if (page.user_id === userId) {
    const shared = await env.DB.prepare("SELECT 1 FROM note_page_members WHERE note_page_id=?1 LIMIT 1")
      .bind(row.id)
      .first();
    return {
      resource: "page",
      id: row.id,
      version: row.version,
      deleted: false,
      data: await toNotePage(env, env.DB, page, shared ? { role: "owner" } : undefined),
    };
  }
  return {
    resource: "page",
    id: row.id,
    version: row.version,
    deleted: false,
    data: await toNotePage(env, env.DB, page, {
      role: "member",
      root: !!page.shared_root,
      mine: page.created_by === userId,
    }),
  };
}

export async function pullWriting(env: Env, userId: string, query: WritingSyncPull): Promise<WritingSyncPage> {
  const access = await accessState(env.DB, userId);
  const clock = await env.DB.prepare("SELECT version FROM writing_sync_clock WHERE singleton=1").first<{
    version: number;
  }>();
  const until = query.until ?? clock?.version ?? 0;
  if (!clock || query.after > until || until > clock.version) throw new WritingSyncError("invalid_cursor");
  const rows = await env.DB.prepare(
    "SELECT * FROM writing_sync_versions WHERE version>?1 AND version<=?2 AND (owner_id=?4 OR id IN (SELECT value FROM json_each(?5))) ORDER BY version LIMIT ?3",
  )
    .bind(query.after, until, query.limit + 1, userId, JSON.stringify(access.ids))
    .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit);
  const visible = bounded.filter((row) => row.owner_id === userId || access.ids.includes(row.id));
  const documents = await Promise.all(visible.map((row) => document(env, userId, row)));
  return {
    documents: documents.filter((entry): entry is WritingSyncDocument => !!entry),
    accessible_page_ids: access.ids,
    after: rows.results.length > query.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > query.limit,
  };
}

async function preparedCreate(env: Env, userId: string, op: Extract<WritingSyncOperation, { type: "page.create" }>) {
  let ownerId = userId;
  if (op.data.parent_id) {
    const access = await noteAccess(env.DB, op.data.parent_id, userId);
    if (!access) throw new WritingSyncError("not_found");
    ownerId = access.ownerId;
  }
  const count = await env.DB.prepare("SELECT COUNT(*) n FROM note_pages WHERE user_id=?1")
    .bind(ownerId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.notePages) throw new WritingSyncError("invalid_sync_operation");
  await validateLinks(env, userId, ownerId, op.data);
  const next = await env.DB.prepare(
    "SELECT COALESCE(MAX(position)+1,0) pos FROM note_pages WHERE user_id=?1 AND parent_id IS ?2",
  )
    .bind(ownerId, op.data.parent_id ?? null)
    .first<{ pos: number }>();
  const title = op.data.title ?? "",
    body = op.data.body ?? "",
    dek = await getOrCreateDek(env.DB, env, ownerId);
  const titleEnc = dek ? await encryptField(title, dek, "note_pages", op.id, "title") : null;
  const bodyEnc = dek ? await encryptField(body, dek, "note_pages", op.id, "body") : null;
  return env.DB.prepare(
    `INSERT INTO note_pages(id,user_id,parent_id,kind,title,body,position,title_enc,body_enc,enc,enc_mode,created_by,category_id,source_id)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)`,
  ).bind(
    op.id,
    ownerId,
    op.data.parent_id ?? null,
    op.data.kind,
    dek ? "" : title,
    dek ? "" : body,
    next?.pos ?? 0,
    titleEnc,
    bodyEnc,
    dek ? 1 : 0,
    dek ? "server" : "e2e",
    userId,
    op.data.category_id ?? null,
    op.data.source_id ?? null,
  );
}

async function validateLinks(
  env: Env,
  userId: string,
  ownerId: string,
  data: { category_id?: string | null; source_id?: string | null },
) {
  if (ownerId !== userId && (data.category_id !== undefined || data.source_id !== undefined))
    throw new WritingSyncError("forbidden");
  if (
    data.category_id &&
    !(await env.DB.prepare("SELECT id FROM categories WHERE user_id=?1 AND id=?2")
      .bind(userId, data.category_id)
      .first())
  )
    throw new WritingSyncError("invalid_sync_operation");
  if (
    data.source_id &&
    !(await env.DB.prepare("SELECT id FROM sources WHERE user_id=?1 AND id=?2").bind(userId, data.source_id).first())
  )
    throw new WritingSyncError("invalid_sync_operation");
}

async function preparedUpdate(env: Env, userId: string, op: Extract<WritingSyncOperation, { type: "page.update" }>) {
  const access = await noteAccess(env.DB, op.id, userId);
  if (!access) throw new WritingSyncError("not_found");
  const body = op.data;
  await validateLinks(env, userId, access.ownerId, body);
  if (
    access.role === "member" &&
    (body.parent_id !== undefined ||
      body.position !== undefined ||
      body.title_enc !== undefined ||
      body.body_enc !== undefined)
  )
    throw new WritingSyncError("forbidden");
  if (body.parent_id) {
    if (!(await isValidParent(env.DB, body.parent_id, access.ownerId)))
      throw new WritingSyncError("invalid_sync_operation");
    if (body.parent_id === op.id || (await wouldCycle(env.DB, op.id, body.parent_id, access.ownerId)))
      throw new WritingSyncError("invalid_sync_operation");
  }
  const current = await env.DB.prepare("SELECT * FROM note_pages WHERE id=?1").bind(op.id).first<NotePageRow>();
  if (!current) throw new WritingSyncError("not_found");
  const sets = ["updated_at=datetime('now')"],
    values: unknown[] = [];
  let n = 1;
  const plain =
    (body.title !== undefined || body.body !== undefined) &&
    body.title_enc === undefined &&
    body.body_enc === undefined;
  const dek =
    plain && !(current.enc === 1 && current.enc_mode === "e2e")
      ? await getOrCreateDek(env.DB, env, access.ownerId)
      : null;
  if (dek) {
    const decoded = await toNotePage(env, env.DB, current);
    const title = body.title ?? decoded.title,
      text = body.body ?? decoded.body;
    sets.push("title=''", "body=''", `title_enc=?${n++}`, `body_enc=?${n++}`, "enc=1", "enc_mode='server'");
    values.push(
      await encryptField(title, dek, "note_pages", op.id, "title"),
      await encryptField(text, dek, "note_pages", op.id, "body"),
    );
  } else {
    if (body.title !== undefined) {
      sets.push(`title=?${n++}`);
      values.push(body.title);
    }
    if (body.body !== undefined) {
      sets.push(`body=?${n++}`);
      values.push(body.body);
    }
    if (body.title_enc !== undefined) {
      sets.push(`title_enc=?${n++}`);
      values.push(body.title_enc);
    }
    if (body.body_enc !== undefined) {
      sets.push(`body_enc=?${n++}`);
      values.push(body.body_enc);
    }
  }
  if (body.parent_id !== undefined) {
    sets.push(`parent_id=?${n++}`);
    values.push(body.parent_id);
  }
  if (body.position !== undefined) {
    sets.push(`position=?${n++}`);
    values.push(body.position);
  }
  if (body.category_id !== undefined) {
    sets.push(`category_id=?${n++}`);
    values.push(body.category_id);
  }
  if (body.source_id !== undefined) {
    sets.push(`source_id=?${n++}`);
    values.push(body.source_id);
  }
  return env.DB.prepare(`UPDATE note_pages SET ${sets.join(",")} WHERE id=?${n} AND user_id=?${n + 1}`).bind(
    ...values,
    op.id,
    access.ownerId,
  );
}

async function preparedDelete(env: Env, userId: string, id: string) {
  const access = await noteAccess(env.DB, id, userId);
  if (!access) throw new WritingSyncError("not_found");
  if (access.role !== "owner") {
    const row = await env.DB.prepare("SELECT created_by FROM note_pages WHERE id=?1")
      .bind(id)
      .first<{ created_by: string | null }>();
    const kid = await env.DB.prepare("SELECT 1 FROM note_pages WHERE parent_id=?1 LIMIT 1").bind(id).first();
    if (row?.created_by !== userId || kid) throw new WritingSyncError("forbidden");
  }
  return env.DB.prepare("DELETE FROM note_pages WHERE id=?1 AND user_id=?2").bind(id, access.ownerId);
}

export async function applyWritingOperation(
  env: Env,
  userId: string,
  operation: WritingSyncOperation,
): Promise<WritingSyncResult> {
  const inputHash = await hash(operation);
  const receipt = await env.DB.prepare("SELECT * FROM writing_sync_receipts WHERE user_id=?1 AND operation_id=?2")
    .bind(userId, operation.operation_id)
    .first<any>();
  if (receipt) {
    if (receipt.input_hash !== inputHash || receipt.id !== operation.id)
      throw new WritingSyncError("idempotency_conflict");
    const version =
      receipt.version ??
      (await env.DB.prepare("SELECT version FROM writing_sync_versions WHERE id=?1")
        .bind(operation.id)
        .first<{ version: number }>()
        .then((row) => row?.version));
    if (version == null) throw new WritingSyncError("not_found");
    return {
      status: "applied",
      operation_id: operation.operation_id,
      resource: "page",
      id: operation.id,
      version,
      duplicate: true,
    };
  }
  const current = await env.DB.prepare("SELECT * FROM writing_sync_versions WHERE id=?1")
    .bind(operation.id)
    .first<VersionRow>();
  if (
    operation.type === "page.create"
      ? current && !current.deleted
      : !current || current.deleted || current.version !== operation.base_version
  ) {
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, userId, current) : null,
      proposed: operation,
    };
  }
  const receiptInsert = env.DB.prepare(
    "INSERT INTO writing_sync_receipts(user_id,operation_id,id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5)",
  ).bind(userId, operation.operation_id, operation.id, inputHash, operation.base_version);
  const mutation =
    operation.type === "page.create"
      ? await preparedCreate(env, userId, operation)
      : operation.type === "page.update"
        ? await preparedUpdate(env, userId, operation)
        : await preparedDelete(env, userId, operation.id);
  try {
    await env.DB.batch([receiptInsert, mutation]);
  } catch (error) {
    if (String(error).includes("writing_version_conflict") || String(error).includes("UNIQUE constraint")) {
      const latest = await env.DB.prepare("SELECT * FROM writing_sync_versions WHERE id=?1")
        .bind(operation.id)
        .first<VersionRow>();
      return {
        status: "conflict",
        operation_id: operation.operation_id,
        current: latest ? await document(env, userId, latest) : null,
        proposed: operation,
      };
    }
    throw error;
  }
  const row = await env.DB.prepare("SELECT version FROM writing_sync_versions WHERE id=?1")
    .bind(operation.id)
    .first<{ version: number }>();
  if (!row) throw new WritingSyncError("not_found");
  await env.DB.prepare("UPDATE writing_sync_receipts SET version=?1 WHERE user_id=?2 AND operation_id=?3")
    .bind(row.version, userId, operation.operation_id)
    .run();
  if (operation.type !== "page.delete" && writesBody(operation.data)) await creditWritingDay(env.DB, userId);
  return {
    status: "applied",
    operation_id: operation.operation_id,
    resource: "page",
    id: operation.id,
    version: row.version,
    duplicate: false,
  };
}

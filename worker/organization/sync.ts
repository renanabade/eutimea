import type { Env } from "../env";
import type {
  OrganizationDocument,
  OrganizationPage,
  OrganizationResource,
  OrganizationResult,
  OrganizationSyncOperation,
  OrganizationSyncPull,
} from "../../shared/organization/sync";
import { decryptName, encryptName } from "../lib/sourceCrypto";
import {
  isValidCategoryParent,
  prepareCategoryDelete,
  toCategory,
  wouldCategoryCycle,
  type CategoryRow,
} from "../routes/categories";
export class OrganizationSyncError extends Error {
  constructor(readonly code: "not_found" | "invalid_cursor" | "idempotency_conflict" | "invalid_sync_operation") {
    super(code);
  }
}
type VersionRow = {
  resource: OrganizationResource;
  id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
const resourceOf = (op: OrganizationSyncOperation): OrganizationResource =>
  op.type.startsWith("category.") ? "category" : op.type.startsWith("scenario.") ? "scenario" : "active";
const hash = async (v: unknown) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(v)))), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
async function document(env: Env, row: VersionRow): Promise<OrganizationDocument | null> {
  if (row.deleted)
    return {
      resource: row.resource,
      id: row.id,
      version: row.version,
      deleted: true,
      data: null,
    };
  if (row.resource === "category") {
    const raw = await env.DB.prepare("SELECT * FROM categories WHERE id=?1").bind(row.id).first<CategoryRow>();
    return raw
      ? {
          resource: "category",
          id: row.id,
          version: row.version,
          deleted: false,
          data: await toCategory(env.DB, env, raw),
        }
      : null;
  }
  if (row.resource === "scenario") {
    const raw = await env.DB.prepare("SELECT * FROM scenarios WHERE id=?1").bind(row.id).first<any>();
    return raw
      ? {
          resource: "scenario",
          id: row.id,
          version: row.version,
          deleted: false,
          data: {
            id: raw.id,
            user_id: raw.user_id,
            position: raw.position,
            name: await decryptName(env.DB, env, "scenarios", {
              id: raw.id,
              user_id: raw.user_id,
              title: raw.name,
              title_enc: raw.name_enc,
              enc: raw.enc,
            }),
          },
        }
      : null;
  }
  const user = await env.DB.prepare("SELECT active_scenario_id FROM users WHERE id=?1")
    .bind(row.id)
    .first<{ active_scenario_id: string | null }>();
  return user
    ? {
        resource: "active",
        id: row.id,
        version: row.version,
        deleted: false,
        data: { scenario_id: user.active_scenario_id },
      }
    : null;
}
export async function pullOrganization(env: Env, userId: string, q: OrganizationSyncPull): Promise<OrganizationPage> {
  const clock = await env.DB.prepare("SELECT version FROM organization_sync_clock WHERE singleton=1").first<{
      version: number;
    }>(),
    until = q.until ?? clock?.version ?? 0;
  if (!clock || q.after > until || until > clock.version) throw new OrganizationSyncError("invalid_cursor");
  const rows = await env.DB.prepare(
      "SELECT * FROM organization_sync_versions WHERE owner_id=?1 AND version>?2 AND version<=?3 ORDER BY version LIMIT ?4",
    )
      .bind(userId, q.after, until, q.limit + 1)
      .all<VersionRow>(),
    bounded = rows.results.slice(0, q.limit),
    docs = await Promise.all(bounded.map((row) => document(env, row)));
  return {
    documents: docs.filter((x): x is OrganizationDocument => !!x),
    after: rows.results.length > q.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > q.limit,
  };
}
async function mutation(env: Env, userId: string, op: OrganizationSyncOperation): Promise<D1PreparedStatement[]> {
  if (op.type === "category.create") {
    if (op.data.parent_id && !(await isValidCategoryParent(env.DB, op.data.parent_id, userId)))
      throw new OrganizationSyncError("invalid_sync_operation");
    const pos = await env.DB.prepare(
        "SELECT COALESCE(MAX(position)+1,0) pos FROM categories WHERE user_id=?1 AND parent_id IS ?2",
      )
        .bind(userId, op.data.parent_id ?? null)
        .first<{ pos: number }>(),
      enc = await encryptName(env.DB, env, "categories", userId, op.id, op.data.name);
    return [
      env.DB.prepare(
        "INSERT INTO categories(id,user_id,parent_id,name,icon,color,position,name_enc,enc) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
      ).bind(
        op.id,
        userId,
        op.data.parent_id ?? null,
        enc.title,
        op.data.icon ?? null,
        op.data.color ?? null,
        pos?.pos ?? 0,
        enc.titleEnc,
        enc.enc,
      ),
    ];
  }
  if (op.type === "category.update") {
    const owns = await env.DB.prepare("SELECT 1 FROM categories WHERE id=?1 AND user_id=?2")
      .bind(op.id, userId)
      .first();
    if (!owns) throw new OrganizationSyncError("not_found");
    if (
      op.data.parent_id &&
      (op.data.parent_id === op.id ||
        !(await isValidCategoryParent(env.DB, op.data.parent_id, userId)) ||
        (await wouldCategoryCycle(env.DB, op.id, op.data.parent_id, userId)))
    )
      throw new OrganizationSyncError("invalid_sync_operation");
    const sets = ["updated_at=datetime('now')"],
      vals: unknown[] = [];
    let n = 1;
    if (op.data.name !== undefined) {
      const e = await encryptName(env.DB, env, "categories", userId, op.id, op.data.name);
      sets.push(`name=?${n++}`, `name_enc=?${n++}`, `enc=?${n++}`);
      vals.push(e.title, e.titleEnc, e.enc);
    }
    for (const [k, v] of Object.entries(op.data))
      if (k !== "name" && v !== undefined) {
        sets.push(`${k}=?${n++}`);
        vals.push(k === "hidden" ? (v ? 1 : 0) : v);
      }
    return [
      env.DB.prepare(`UPDATE categories SET ${sets.join(",")} WHERE id=?${n} AND user_id=?${n + 1}`).bind(
        ...vals,
        op.id,
        userId,
      ),
    ];
  }
  if (op.type === "category.delete") return prepareCategoryDelete(env.DB, userId, op.id);
  if (op.type === "scenario.create") {
    const pos = await env.DB.prepare("SELECT COALESCE(MAX(position)+1,0) pos FROM scenarios WHERE user_id=?1")
        .bind(userId)
        .first<{ pos: number }>(),
      e = await encryptName(env.DB, env, "scenarios", userId, op.id, op.data.name);
    return [
      env.DB.prepare("INSERT INTO scenarios(id,user_id,name,position,name_enc,enc) VALUES(?1,?2,?3,?4,?5,?6)").bind(
        op.id,
        userId,
        e.title,
        pos?.pos ?? 0,
        e.titleEnc,
        e.enc,
      ),
      env.DB.prepare("UPDATE users SET active_scenario_id=?1 WHERE id=?2").bind(op.id, userId),
    ];
  }
  if (op.type === "scenario.rename") {
    const e = await encryptName(env.DB, env, "scenarios", userId, op.id, op.data.name);
    return [
      env.DB.prepare("UPDATE scenarios SET name=?1,name_enc=?2,enc=?3 WHERE id=?4 AND user_id=?5").bind(
        e.title,
        e.titleEnc,
        e.enc,
        op.id,
        userId,
      ),
    ];
  }
  if (op.type === "scenario.delete")
    return [
      env.DB.prepare("UPDATE sources SET scenario_id=NULL WHERE user_id=?1 AND scenario_id=?2").bind(userId, op.id),
      env.DB.prepare("UPDATE users SET active_scenario_id=NULL WHERE id=?1 AND active_scenario_id=?2").bind(
        userId,
        op.id,
      ),
      env.DB.prepare("DELETE FROM scenarios WHERE id=?1 AND user_id=?2").bind(op.id, userId),
    ];
  if (
    op.data.scenario_id &&
    !(await env.DB.prepare("SELECT 1 FROM scenarios WHERE id=?1 AND user_id=?2")
      .bind(op.data.scenario_id, userId)
      .first())
  )
    throw new OrganizationSyncError("not_found");
  return [env.DB.prepare("UPDATE users SET active_scenario_id=?1 WHERE id=?2").bind(op.data.scenario_id, userId)];
}
export async function applyOrganizationOperation(
  env: Env,
  userId: string,
  op: OrganizationSyncOperation,
): Promise<OrganizationResult> {
  const resource = resourceOf(op),
    inputHash = await hash(op),
    receipt = await env.DB.prepare("SELECT * FROM organization_sync_receipts WHERE user_id=?1 AND operation_id=?2")
      .bind(userId, op.operation_id)
      .first<any>();
  if (receipt) {
    if (receipt.input_hash !== inputHash || receipt.resource !== resource || receipt.id !== op.id)
      throw new OrganizationSyncError("idempotency_conflict");
    const v =
      receipt.version ??
      (await env.DB.prepare("SELECT version FROM organization_sync_versions WHERE resource=?1 AND id=?2")
        .bind(resource, op.id)
        .first<{ version: number }>()
        .then((x) => x?.version));
    if (v == null) throw new OrganizationSyncError("not_found");
    return {
      status: "applied",
      operation_id: op.operation_id,
      resource,
      id: op.id,
      version: v,
      duplicate: true,
    };
  }
  const current = await env.DB.prepare(
    "SELECT * FROM organization_sync_versions WHERE resource=?1 AND id=?2 AND owner_id=?3",
  )
    .bind(resource, op.id, userId)
    .first<VersionRow>();
  if (
    op.type.endsWith(".create")
      ? current && !current.deleted
      : !current || current.deleted || current.version !== op.base_version
  )
    return {
      status: "conflict",
      operation_id: op.operation_id,
      current: current ? await document(env, current) : null,
    };
  const rec = env.DB.prepare(
    "INSERT INTO organization_sync_receipts(user_id,operation_id,resource,id,input_hash,base_version)VALUES(?1,?2,?3,?4,?5,?6)",
  ).bind(userId, op.operation_id, resource, op.id, inputHash, op.base_version);
  try {
    await env.DB.batch([rec, ...(await mutation(env, userId, op))]);
  } catch (e) {
    if (String(e).includes("organization_version_conflict") || String(e).includes("UNIQUE constraint")) {
      const latest = await env.DB.prepare("SELECT * FROM organization_sync_versions WHERE resource=?1 AND id=?2")
        .bind(resource, op.id)
        .first<VersionRow>();
      return {
        status: "conflict",
        operation_id: op.operation_id,
        current: latest ? await document(env, latest) : null,
      };
    }
    throw e;
  }
  const row = await env.DB.prepare("SELECT version FROM organization_sync_versions WHERE resource=?1 AND id=?2")
    .bind(resource, op.id)
    .first<{ version: number }>();
  if (!row) throw new OrganizationSyncError("not_found");
  await env.DB.prepare("UPDATE organization_sync_receipts SET version=?1 WHERE user_id=?2 AND operation_id=?3")
    .bind(row.version, userId, op.operation_id)
    .run();
  return {
    status: "applied",
    operation_id: op.operation_id,
    resource,
    id: op.id,
    version: row.version,
    duplicate: false,
  };
}

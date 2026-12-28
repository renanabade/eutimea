import type { AddItem, UpdateItem } from "../../shared/schemas";
import { shoppingItemPayloadSchema } from "../../shared/schemas";
import { LIMITS } from "../../shared/limits";
import type { SourceItem } from "../../shared/types";
import type { Env } from "../env";
import type { SourceVersionCondition } from "./commands";
import { sourceAccess } from "../lib/access";
import { decryptItemFields, encryptItemFields, encryptItemFieldsWithDek } from "../lib/sourceCrypto";
import { getOrCreateDek } from "../lib/contentCrypto";

type SourceItemDomainError = "not_found" | "invalid_payload" | "invalid_assignee" | "limit_reached";

export type PreparedSourceItemMutation =
  { ok: true; statements: D1PreparedStatement[]; effects: SourceItem[] } | { ok: false; error: SourceItemDomainError };

type ItemRow = {
  id: string;
  source_id: string;
  user_id: string;
  kind: string | null;
  title: string;
  payload_json: string;
  position: number;
  hidden: number;
  created_by: string | null;
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
};

function safeParse(value: string): Record<string, unknown> {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function invalidPayload(sourceType: string, payload: unknown): boolean {
  return sourceType === "shopping" && !shoppingItemPayloadSchema.safeParse(payload).success;
}

export async function sourceItemAssigneeHasAccess(
  db: D1Database,
  sourceId: string,
  assigneeId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 FROM sources s
     WHERE s.id = ?1 AND (
       s.user_id = ?2 OR EXISTS (
         SELECT 1 FROM source_members sm WHERE sm.source_id = s.id AND sm.user_id = ?2
       )
     )`,
    )
    .bind(sourceId, assigneeId)
    .first();
  return !!row;
}

export async function prepareSourceItemCreateBatch(
  env: Env,
  actorId: string,
  sourceId: string,
  items: AddItem[],
  condition?: SourceVersionCondition,
  ids?: string[],
): Promise<PreparedSourceItemMutation> {
  const access = await sourceAccess(env.DB, sourceId, actorId);
  if (!access) return { ok: false, error: "not_found" };
  const source = await env.DB.prepare("SELECT type FROM sources WHERE id=?1").bind(sourceId).first<{ type: string }>();
  if (!source) return { ok: false, error: "not_found" };
  for (const item of items) {
    if (invalidPayload(source.type, item.payload ?? {})) return { ok: false, error: "invalid_payload" };
    if (item.assignee_id && !(await sourceItemAssigneeHasAccess(env.DB, sourceId, item.assignee_id))) {
      return { ok: false, error: "invalid_assignee" };
    }
  }
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(MAX(position)+1,0) AS next_position FROM source_items WHERE source_id=?1",
  )
    .bind(sourceId)
    .first<{ n: number; next_position: number }>();
  if ((count?.n ?? 0) + items.length > LIMITS.itemsPerSource) return { ok: false, error: "limit_reached" };

  return prepareSourceItemInserts(
    env,
    { actorId, sourceId, ownerId: access.ownerId, firstPosition: count?.next_position ?? 0 },
    items,
    condition,
    ids,
  );
}

/** Internal row preparation. Callers must authorize existing sources and validate input/limits;
 * a newly allocated source can use this before its INSERT commits. One DEK lookup per batch. */
export async function prepareSourceItemInserts(
  env: Env,
  {
    actorId,
    sourceId,
    ownerId,
    firstPosition,
  }: { actorId: string; sourceId: string; ownerId: string; firstPosition: number },
  items: AddItem[],
  condition?: SourceVersionCondition,
  ids?: string[],
): Promise<Extract<PreparedSourceItemMutation, { ok: true }>> {
  const statements: D1PreparedStatement[] = [];
  const effects: SourceItem[] = [];

  // A DEK É RESOLVIDA UMA VEZ, e não uma por item. Medido num lote de 80 livros: a versão anterior
  // gastava 13,7 s DENTRO da tool, com o modelo em 1 ms — ~170 ms por livro, todos em resolução de
  // chave repetida. `encryptItemFieldsWithDek` existe exatamente para isto e não estava sendo usada
  // no único lugar onde o lote é grande de verdade.
  const dek = await getOrCreateDek(env.DB, env, ownerId);
  for (const [index, item] of items.entries()) {
    const id = ids?.[index] ?? crypto.randomUUID();
    const payload = item.payload ?? {};
    const position = firstPosition + index;
    const encrypted = await encryptItemFieldsWithDek(dek, id, item.title, payload);
    statements.push(
      env.DB.prepare(
        `INSERT INTO source_items (id,source_id,user_id,kind,title,payload_json,position,created_by,title_enc,payload_enc,enc)
       SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11${condition ? ` WHERE ${condition.sql}` : ""}`,
      ).bind(
        id,
        sourceId,
        ownerId,
        item.kind ?? null,
        encrypted.title,
        encrypted.payloadJson,
        position,
        actorId,
        encrypted.titleEnc,
        encrypted.payloadEnc,
        encrypted.enc,
        ...(condition?.values ?? []),
      ),
    );
    if (item.assignee_id) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO source_item_assignees (item_id,source_id,user_id,assigned_by) SELECT ?1,?2,?3,?4${condition ? ` WHERE ${condition.sql}` : ""}`,
        ).bind(id, sourceId, item.assignee_id, actorId, ...(condition?.values ?? [])),
      );
    }
    effects.push({
      id,
      source_id: sourceId,
      user_id: ownerId,
      kind: item.kind ?? null,
      title: item.title,
      payload,
      position,
      hidden: false,
      created_by: actorId,
      assignee_id: item.assignee_id ?? null,
    });
  }
  return { ok: true, statements, effects };
}

export async function prepareSourceItemUpdate(
  env: Env,
  actorId: string,
  sourceId: string,
  itemId: string,
  patch: UpdateItem & { date?: string | null },
  {
    skipEmpty = false,
    payloadPatch,
    requiredSourceType,
    pendingStudyVersion,
  }: {
    skipEmpty?: boolean;
    payloadPatch?: Record<string, unknown>;
    requiredSourceType?: string;
    pendingStudyVersion?: number;
  } = {},
): Promise<PreparedSourceItemMutation> {
  const access = await sourceAccess(env.DB, sourceId, actorId);
  if (!access) return { ok: false, error: "not_found" };
  const row = await env.DB.prepare(
    `SELECT si.*, s.type AS source_type,
       (SELECT user_id FROM source_item_assignees WHERE item_id=si.id AND source_id=si.source_id) AS assignee_id
     FROM source_items si JOIN sources s ON s.id=si.source_id
     WHERE si.id=?1 AND si.source_id=?2`,
  )
    .bind(itemId, sourceId)
    .first<ItemRow & { source_type: string; assignee_id: string | null }>();
  if (!row) return { ok: false, error: "not_found" };
  if (requiredSourceType && row.source_type !== requiredSourceType) return { ok: false, error: "not_found" };
  // The chat treats an empty edit as a no-op, after checking access/existence.
  // HTTP PATCH keeps its existing timestamp update even with an empty body.
  if (skipEmpty && Object.values(patch).every((value) => value === undefined) && !payloadPatch) {
    return { ok: true, statements: [], effects: [] };
  }
  if (patch.payload !== undefined && invalidPayload(row.source_type, patch.payload))
    return { ok: false, error: "invalid_payload" };
  if (patch.assignee_id && !(await sourceItemAssigneeHasAccess(env.DB, sourceId, patch.assignee_id))) {
    return { ok: false, error: "invalid_assignee" };
  }

  const plain = await decryptItemFields(env.DB, env, row, safeParse(row.payload_json));
  const nextTitle = patch.title ?? plain.title;
  // HTTP payload replaces the object; the chat's date changes only that field.
  const payload = { ...(patch.payload ?? plain.payload), ...(payloadPatch ?? {}) };
  const nextPayload = patch.date === undefined ? payload : { ...payload, date: patch.date ?? "" };
  const nextKind = patch.kind ?? row.kind;
  const nextPosition = patch.position ?? row.position;
  const nextHidden = patch.hidden ?? row.hidden === 1;
  const nextAssignee = patch.assignee_id === undefined ? row.assignee_id : patch.assignee_id;
  const statements: D1PreparedStatement[] = [];

  const sets = ["updated_at=datetime('now')"];
  const values: unknown[] = [];
  let parameter = 1;
  if (
    patch.title !== undefined ||
    patch.payload !== undefined ||
    patch.date !== undefined ||
    payloadPatch !== undefined
  ) {
    const encrypted = await encryptItemFields(env.DB, env, row.user_id, itemId, nextTitle, nextPayload);
    for (const [column, value] of [
      ["title", encrypted.title],
      ["payload_json", encrypted.payloadJson],
      ["title_enc", encrypted.titleEnc],
      ["payload_enc", encrypted.payloadEnc],
      ["enc", encrypted.enc],
    ] as Array<[string, unknown]>) {
      sets.push(`${column}=?${parameter++}`);
      values.push(value);
    }
  }
  if (patch.kind !== undefined) {
    sets.push(`kind=?${parameter++}`);
    values.push(patch.kind);
  }
  if (patch.position !== undefined) {
    sets.push(`position=?${parameter++}`);
    values.push(patch.position);
  }
  if (patch.hidden !== undefined) {
    sets.push(`hidden=?${parameter++}`);
    values.push(patch.hidden ? 1 : 0);
  }
  const guard =
    pendingStudyVersion === undefined
      ? ""
      : ` AND EXISTS(SELECT 1 FROM academic_sync_versions v WHERE v.resource='item' AND v.id=source_items.id AND v.version=?${parameter + 2})
    AND NOT EXISTS(SELECT 1 FROM completion_log c WHERE c.source_id=source_items.source_id AND c.done=1 AND substr(c.source_key,-length(source_items.id)-1)='|'||source_items.id)`;
  statements.push(
    env.DB.prepare(
      `UPDATE source_items SET ${sets.join(",")} WHERE id=?${parameter} AND source_id=?${parameter + 1}${guard}`,
    ).bind(...values, itemId, sourceId, ...(pendingStudyVersion === undefined ? [] : [pendingStudyVersion])),
  );
  if (patch.assignee_id !== undefined) {
    statements.push(
      patch.assignee_id
        ? env.DB.prepare(
            `INSERT INTO source_item_assignees (item_id,source_id,user_id,assigned_by,updated_at)
         VALUES (?1,?2,?3,?4,datetime('now'))
         ON CONFLICT(item_id) DO UPDATE SET user_id=?3,assigned_by=?4,updated_at=datetime('now')`,
          ).bind(itemId, sourceId, patch.assignee_id, actorId)
        : env.DB.prepare("DELETE FROM source_item_assignees WHERE item_id=?1 AND source_id=?2").bind(itemId, sourceId),
    );
  }

  return {
    ok: true,
    statements,
    effects: [
      {
        id: itemId,
        source_id: sourceId,
        user_id: row.user_id,
        kind: nextKind,
        title: nextTitle,
        payload: nextPayload,
        position: nextPosition,
        hidden: nextHidden,
        created_by: row.created_by,
        assignee_id: nextAssignee,
      },
    ],
  };
}

export async function deleteSourceItem(
  db: D1Database,
  actorId: string,
  sourceId: string,
  itemId: string,
): Promise<{ ok: true } | { ok: false; error: "not_found" }> {
  if (!(await sourceAccess(db, sourceId, actorId))) return { ok: false, error: "not_found" };
  const exists = await db
    .prepare("SELECT 1 FROM source_items WHERE id=?1 AND source_id=?2")
    .bind(itemId, sourceId)
    .first();
  if (!exists) return { ok: false, error: "not_found" };
  await db.prepare("DELETE FROM source_items WHERE id=?1 AND source_id=?2").bind(itemId, sourceId).run();
  return { ok: true };
}

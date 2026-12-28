import type { Env } from "../env";
import type {
  AgendaSyncDocument,
  AgendaSyncOperation,
  AgendaSyncPage,
  AgendaSyncPull,
  AgendaSyncResource,
  AgendaSyncResult,
} from "../../shared/agenda/sync";
import { sourceAccess } from "../lib/access";
import { decryptTitle, decorateSourceConfigForClient } from "../lib/sourceCrypto";
import { decryptField, getOrCreateDek } from "../lib/contentCrypto";
import {
  deleteAgendaEvent,
  prepareAgendaEventCreate,
  prepareAgendaEventUpdate,
  toEvent,
  type EventRow,
} from "../lib/agendaEvents";
import { deleteAgendaException, upsertAgendaException } from "../lib/agendaExceptions";
import { stopAgendaRecurrence } from "../lib/agendaRecurrence";
import { updateSourceCommand } from "../sources/commands";

export type AgendaSyncErrorCode =
  | "read_only"
  | "not_found"
  | "not_agenda"
  | "idempotency_conflict"
  | "invalid_sync_operation"
  | "invalid_cursor"
  | "resource_id_unavailable";
export class AgendaSyncError extends Error {
  constructor(readonly code: AgendaSyncErrorCode) {
    super(code);
  }
}

type VersionRow = {
  resource: AgendaSyncResource;
  id: string;
  source_id: string;
  owner_id: string;
  version: number;
  deleted: number;
};
type Receipt = {
  resource: AgendaSyncResource;
  id: string;
  source_id: string;
  version: number | null;
  input_hash: string;
};
const resourceOf = (operation: AgendaSyncOperation): AgendaSyncResource =>
  operation.type.startsWith("source.") ? "source" : operation.type.startsWith("exception.") ? "exception" : "event";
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

async function accessibleSourceIds(db: D1Database, userId: string) {
  const rows = await db
    .prepare(
      "SELECT s.id FROM sources s LEFT JOIN source_members m ON m.source_id=s.id AND m.user_id=?1 WHERE s.type='calendar' AND (s.user_id=?1 OR m.user_id IS NOT NULL)",
    )
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}

async function document(env: Env, row: VersionRow): Promise<AgendaSyncDocument | null> {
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
    const source = await env.DB.prepare("SELECT * FROM sources WHERE id=?1 AND type='calendar'")
      .bind(row.id)
      .first<any>();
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
        type: "calendar",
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
  if (row.resource === "event") {
    const event = await env.DB.prepare("SELECT * FROM agenda_events WHERE id=?1 AND source_id=?2")
      .bind(row.id, row.source_id)
      .first<EventRow>();
    if (!event) return null;
    const assigned = await env.DB.prepare("SELECT user_id FROM agenda_event_assignees WHERE event_id=?1")
      .bind(row.id)
      .first<{ user_id: string }>();
    return {
      resource: "event",
      id: row.id,
      source_id: row.source_id,
      version: row.version,
      deleted: false,
      data: await toEvent(await getOrCreateDek(env.DB, env, row.owner_id), event, assigned?.user_id ?? null),
    };
  }
  const exception = await env.DB.prepare("SELECT * FROM agenda_exceptions WHERE id=?1").bind(row.id).first<any>();
  if (!exception) return null;
  const payload = json(exception.payload_json);
  const dek = await getOrCreateDek(env.DB, env, row.owner_id);
  if (exception.enc === 1 && exception.title_enc && dek)
    payload.title = await decryptField(exception.title_enc, dek, "agenda_exceptions", exception.id, "title");
  if (exception.enc === 1 && exception.location_enc && dek)
    payload.location = await decryptField(exception.location_enc, dek, "agenda_exceptions", exception.id, "location");
  return {
    resource: "exception",
    id: row.id,
    source_id: row.source_id,
    version: row.version,
    deleted: false,
    data: {
      id: exception.id,
      user_id: exception.user_id,
      source_id: row.source_id,
      series_id: exception.series_id,
      original_date: exception.original_date,
      action: exception.action,
      payload,
    },
  };
}

export async function pullAgenda(env: Env, userId: string, query: AgendaSyncPull): Promise<AgendaSyncPage> {
  const accessible = await accessibleSourceIds(env.DB, userId);
  const clock = await env.DB.prepare("SELECT version FROM agenda_sync_clock WHERE singleton=1").first<{
    version: number;
  }>();
  const until = query.until ?? clock?.version ?? 0;
  if (!clock || query.after > until || until > clock.version) throw new AgendaSyncError("invalid_cursor");
  const rows = await env.DB.prepare(
    "SELECT * FROM agenda_sync_versions WHERE version>?1 AND version<=?2 AND (owner_id=?4 OR source_id IN (SELECT value FROM json_each(?5))) ORDER BY version LIMIT ?3",
  )
    .bind(query.after, until, query.limit + 1, userId, JSON.stringify(accessible))
    .all<VersionRow>();
  const bounded = rows.results.slice(0, query.limit);
  const documents = await Promise.all(
    bounded
      .filter((row) => row.owner_id === userId || accessible.includes(row.source_id))
      .map((row) => document(env, row)),
  );
  return {
    documents: documents.filter((entry): entry is AgendaSyncDocument => !!entry),
    accessible_source_ids: accessible,
    after: rows.results.length > query.limit ? bounded.at(-1)!.version : until,
    until,
    has_more: rows.results.length > query.limit,
  };
}

export async function applyAgendaOperation(
  env: Env,
  userId: string,
  operation: AgendaSyncOperation,
): Promise<AgendaSyncResult> {
  const resource = resourceOf(operation);
  const access = await sourceAccess(env.DB, operation.source_id, userId);
  if (!access) throw new AgendaSyncError("not_found");
  if (access.type !== "calendar") throw new AgendaSyncError("not_agenda");
  if (operation.type === "source.update" && (operation.id !== operation.source_id || access.role !== "owner"))
    throw new AgendaSyncError("not_found");
  if (operation.type === "event.create" && operation.data.source_id !== operation.source_id)
    throw new AgendaSyncError("invalid_sync_operation");

  const inputHash = await hash(operation);
  const receipt = await env.DB.prepare(
    "SELECT resource,id,source_id,version,input_hash FROM agenda_sync_receipts WHERE user_id=?1 AND operation_id=?2",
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
      throw new AgendaSyncError("idempotency_conflict");
    const configVersion =
      resource === "source"
        ? await env.DB.prepare("SELECT config_version FROM sources WHERE id=?1 AND type='calendar'")
            .bind(operation.source_id)
            .first<{ config_version: number }>()
            .then((value) => value?.config_version)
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
    "SELECT * FROM agenda_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
  )
    .bind(resource, operation.id, operation.source_id)
    .first<VersionRow>();
  const source =
    resource === "source"
      ? await env.DB.prepare("SELECT config_version FROM sources WHERE id=?1 AND type='calendar'")
          .bind(operation.source_id)
          .first<{ config_version: number }>()
      : null;
  const expectedCurrent = resource === "source" ? (source?.config_version ?? null) : (current?.version ?? null);
  if (expectedCurrent !== operation.base_version || current?.deleted)
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current) : null,
    };
  const receiptInsert = env.DB.prepare(
    "INSERT INTO agenda_sync_receipts(user_id,operation_id,resource,id,source_id,input_hash,base_version) VALUES(?1,?2,?3,?4,?5,?6,?7)",
  ).bind(
    userId,
    operation.operation_id,
    resource,
    operation.id,
    operation.source_id,
    inputHash,
    operation.base_version,
  );

  let configVersion: number | undefined;
  try {
    if (operation.type === "event.create") {
      const prepared = await prepareAgendaEventCreate(env, userId, operation.data, { id: operation.id });
      if (!prepared.ok)
        throw new AgendaSyncError(
          prepared.error === "not_found" || prepared.error === "read_only" ? prepared.error : "invalid_sync_operation",
        );
      await env.DB.batch([receiptInsert, ...prepared.statements]);
    } else if (operation.type === "event.update") {
      const prepared = await prepareAgendaEventUpdate(env, userId, operation.id, operation.data);
      if (!prepared.ok)
        throw new AgendaSyncError(
          prepared.error === "not_found" || prepared.error === "read_only" ? prepared.error : "invalid_sync_operation",
        );
      await env.DB.batch([receiptInsert, ...prepared.statements]);
    } else if (operation.type === "event.delete") {
      const deleted = await deleteAgendaEvent(env.DB, userId, operation.id, undefined, (statements) =>
        env.DB.batch([receiptInsert, ...statements]),
      );
      if (!deleted.ok) throw new AgendaSyncError("not_found");
    } else if (operation.type === "recurrence.stop") {
      const stopped = await stopAgendaRecurrence(env.DB, userId, operation.id, operation.data.from_date, (statements) =>
        env.DB.batch([receiptInsert, ...statements]),
      );
      if (!stopped.ok)
        throw new AgendaSyncError(
          stopped.error === "not_found" || stopped.error === "read_only" ? stopped.error : "invalid_sync_operation",
        );
    } else if (operation.type === "exception.upsert") {
      if (
        !(await env.DB.prepare("SELECT 1 FROM agenda_events WHERE id=?1 AND source_id=?2")
          .bind(operation.data.series_id, operation.source_id)
          .first())
      )
        throw new AgendaSyncError("invalid_sync_operation");
      const result = await upsertAgendaException(env, userId, operation.data, {
        id: operation.id,
        commit: (statement) => env.DB.batch([receiptInsert, statement]).then((rows) => rows.at(-1)!),
      });
      if (!result.ok)
        throw new AgendaSyncError(
          result.error === "not_found" || result.error === "read_only" ? result.error : "invalid_sync_operation",
        );
    } else if (operation.type === "exception.delete") {
      const result = await deleteAgendaException(
        env.DB,
        userId,
        operation.data.series_id,
        operation.data.original_date,
        (statement) => env.DB.batch([receiptInsert, statement]).then((rows) => rows.at(-1)!),
      );
      if (!result.ok || result.id !== operation.id)
        throw new AgendaSyncError(!result.ok && result.error === "read_only" ? "read_only" : "not_found");
    } else if (operation.type === "source.update") {
      const result = await updateSourceCommand(env, userId, operation.source_id, operation.data, (statements) =>
        env.DB.batch([
          receiptInsert,
          ...statements,
          env.DB.prepare("UPDATE sources SET config_version=config_version+1 WHERE id=?1 AND type='calendar'").bind(
            operation.source_id,
          ),
        ]),
      );
      if (!result.ok) throw new AgendaSyncError(result.error === "not_found" ? "not_found" : "invalid_sync_operation");
      configVersion = await env.DB.prepare("SELECT config_version FROM sources WHERE id=?1 AND type='calendar'")
        .bind(operation.source_id)
        .first<{ config_version: number }>()
        .then((value) => value?.config_version);
    } else {
      throw new AgendaSyncError("invalid_sync_operation");
    }
  } catch (error) {
    if (error instanceof AgendaSyncError) throw error;
    if (String(error).includes("agenda_")) {
      const latest = await env.DB.prepare(
        "SELECT * FROM agenda_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
      )
        .bind(resource, operation.id, operation.source_id)
        .first<VersionRow>();
      return {
        status: "conflict",
        operation_id: operation.operation_id,
        current: latest ? await document(env, latest) : null,
      };
    }
    if (String(error).includes("UNIQUE") || String(error).includes("constraint"))
      throw new AgendaSyncError("resource_id_unavailable");
    throw error;
  }
  const row = await env.DB.prepare(
    "SELECT version FROM agenda_sync_versions WHERE resource=?1 AND id=?2 AND source_id=?3",
  )
    .bind(resource, operation.id, operation.source_id)
    .first<{ version: number }>();
  if (!row)
    return {
      status: "conflict",
      operation_id: operation.operation_id,
      current: current ? await document(env, current) : null,
    };
  await env.DB.prepare("UPDATE agenda_sync_receipts SET version=?1 WHERE user_id=?2 AND operation_id=?3")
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

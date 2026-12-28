// worker/sources/commands.ts: CREATING A SOURCE, in a single place.
//
// This logic was born inside `POST /api/sources` and stayed there: singleton per routine, source cap, scenario
// stamp, position, title encryption, section label encryption and planner text encryption. None of this is a "route
// detail": it is what creating a source means in this product.
//
// It moves out now because the Assistant came to need to create the correct structure when it does not exist (a
// Timetable, when the person sends their college timetable to an empty account). The alternative would be a second
// implementation inside the Assistant, and a second implementation of encryption and limits is the most predictable
// way for one of the two to age unnoticed.
//
// What does NOT live here: building the route's HTTP response (items, decorated categories, config decoration for
// the client). That is presentation, and stays in the route.

import type { Env } from "../env";
import { sourceAccess } from "../lib/access";
import { GLOBAL_SCENARIO_TYPES, type SourceType } from "../../shared/types";
import { SINGLETON_TYPES } from "../../shared/templates";
import { LIMITS } from "../../shared/limits";
import {
  encryptTitle,
  encryptSectionsForWrite,
  encryptPlannerConfigForWrite,
  decoratePlannerForClient,
  type PlannerTextRow,
} from "../lib/sourceCrypto";
import { mutateTimetableConfig } from "../../shared/timetableConfig";
import { mutatePlannerConfig } from "../../shared/plannerConfig";
import type { PlannerConfigMutation, TimetableConfigMutation, UpdateSource } from "../../shared/schemas";

export type CreateSourceCommandInput = {
  id?: string;
  type: SourceType;
  title: string;
  icon?: string | null;
  color?: string | null;
  config?: Record<string, unknown>;
  categoryIds?: string[];
};

export type CreateSourceCommandResult =
  | {
      ok: true;
      sourceId: string;
      position: number;
      scenarioId: string | null;
      deduped: false;
      /**
       * What encryption did to the config: the route needs this to return the decorated config to the client,
       * exactly as before. It is the only leak of internal detail in this contract, and it exists so as not to
       * change the response of a route the whole UI consumes.
       */
      plannerEncrypted: boolean;
      sectionsConfig: Record<string, unknown> | null;
      sectionsFields: {
        sections_conv: number;
        sections_enc: number;
        sections_label_json: string | null;
        sections_label_enc: string | null;
      } | null;
    }
  /** Singleton type that already existed in this routine: return the existing one, without creating. */
  | { ok: true; sourceId: string; deduped: true }
  | { ok: false; error: "limit_reached" };

/**
 * Creates the source with all product rules applied. Idempotent for singleton types (Rhythm, Tasks, Picker): asking
 * again returns what already exists, in the routine where it would be born.
 */
export async function createSourceCommand(
  env: Env,
  userId: string,
  input: CreateSourceCommandInput,
): Promise<CreateSourceCommandResult> {
  const prepared = await prepareSourceCreate(env, userId, input);
  if (!prepared.ok) return prepared;
  const { statements, ...result } = prepared;
  try {
    if (statements.length) await env.DB.batch(statements);
  } catch (error) {
    if (
      input.id &&
      (await env.DB.prepare("SELECT id FROM sources WHERE id=?1 AND user_id=?2").bind(input.id, userId).first())
    )
      return { ok: true, sourceId: input.id, deduped: true };
    throw error;
  }
  return result;
}

type PreparedSourceCreate =
  | (Extract<CreateSourceCommandResult, { ok: true }> & { statements: D1PreparedStatement[] })
  | Extract<CreateSourceCommandResult, { ok: false }>;

/** Prepares a source for a caller-owned batch, e.g. source + books + assistant receipt. */
export async function prepareSourceCreate(
  env: Env,
  userId: string,
  input: CreateSourceCommandInput,
): Promise<PreparedSourceCreate> {
  if (
    input.id &&
    (await env.DB.prepare("SELECT id FROM sources WHERE id=?1 AND user_id=?2").bind(input.id, userId).first())
  )
    return { ok: true, sourceId: input.id, deduped: true, statements: [] };
  const config = input.config ?? {};
  const categoryIds = input.categoryIds ?? [];

  // ACTIVE routine: the new source is born stamped with it (routine profiles). NULL = implicit "Rotina 1". GLOBAL
  // types (calendar/note/timetable) never get stamped: they show up in every routine.
  const owner = await env.DB.prepare("SELECT active_scenario_id FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ active_scenario_id: string | null }>();
  const stampScenario = GLOBAL_SCENARIO_TYPES.includes(input.type) ? null : (owner?.active_scenario_id ?? null);

  if (SINGLETON_TYPES.includes(input.type)) {
    // Dedupe by the ROUTINE where the source WOULD BE BORN: rhythm follows the active routine; a global type is
    // born with scenario_id NULL, and the existing one is also looked up by NULL.
    const existing = await env.DB.prepare(
      "SELECT id FROM sources WHERE user_id = ?1 AND type = ?2 AND scenario_id IS ?3 ORDER BY position LIMIT 1",
    )
      .bind(userId, input.type, stampScenario)
      .first<{ id: string }>();
    if (existing) return { ok: true, sourceId: existing.id, deduped: true, statements: [] };
  }

  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.sources) return { ok: false, error: "limit_reached" };

  const next = await env.DB.prepare("SELECT COALESCE(MAX(position) + 1, 0) AS pos FROM sources WHERE user_id = ?1")
    .bind(userId)
    .first<{ pos: number }>();
  const position = next?.pos ?? 0;
  const id = input.id ?? crypto.randomUUID();

  // 0023: mandatory encryption with no ceremony: the title is born encrypted ('server' regime) if encryption is on;
  // no instant of plaintext is ever stored in the database.
  const titleEnc = await encryptTitle(env.DB, env, "sources", userId, id, input.title);
  const plannerWrite =
    input.type === "planner" ||
    input.type === "timetable" ||
    (input.type === "cycle" && Object.prototype.hasOwnProperty.call(config, "timetable"))
      ? await encryptPlannerConfigForWrite(env.DB, env, "sources", userId, id, config)
      : null;
  const configAfterPlanner = plannerWrite?.config ?? config;
  const sectionsWrite = await encryptSectionsForWrite(env.DB, env, "sources", userId, id, configAfterPlanner);
  const configForDb = sectionsWrite ? sectionsWrite.config : configAfterPlanner;

  const statements = [
    env.DB.prepare(
      `INSERT INTO sources (id, user_id, type, title, icon, color, config_json, position, scenario_id, title_enc, enc,
                          sections_conv, sections_enc, sections_label_json, sections_label_enc,
                          planner_conv, planner_enc, planner_text_json, planner_text_enc)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`,
    ).bind(
      id,
      userId,
      input.type,
      titleEnc.title,
      input.icon ?? null,
      input.color ?? null,
      JSON.stringify(configForDb),
      position,
      stampScenario,
      titleEnc.titleEnc,
      titleEnc.enc,
      sectionsWrite?.sectionsConv ?? 0,
      sectionsWrite?.sectionsEnc ?? 0,
      sectionsWrite?.sectionsLabelJson ?? null,
      sectionsWrite?.sectionsLabelEnc ?? null,
      plannerWrite?.plannerConv ?? 0,
      plannerWrite?.plannerEnc ?? 0,
      plannerWrite?.plannerTextJson ?? null,
      plannerWrite?.plannerTextEnc ?? null,
    ),
  ];

  for (let index = 0; index < categoryIds.length; index += 1) {
    statements.push(
      env.DB.prepare(
        // Links only an Area of the account itself: someone else's id is ignored, as the update refuses it.
        "INSERT OR IGNORE INTO source_categories (source_id, category_id, position) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM categories WHERE id = ?2 AND user_id = ?4)",
      ).bind(id, categoryIds[index], index, userId),
    );
  }

  return {
    ok: true,
    sourceId: id,
    position,
    scenarioId: stampScenario,
    deduped: false,
    statements,
    plannerEncrypted: plannerWrite !== null,
    sectionsConfig: sectionsWrite ? sectionsWrite.config : null,
    sectionsFields: sectionsWrite
      ? {
          sections_conv: sectionsWrite.sectionsConv,
          sections_enc: sectionsWrite.sectionsEnc,
          sections_label_json: sectionsWrite.sectionsLabelJson,
          sections_label_enc: sectionsWrite.sectionsLabelEnc,
        }
      : null,
  };
}

export type TimetableCommandResult =
  { ok: true; config: Record<string, unknown>; configVersion: number } | { ok: false; error: string };

function safeConfig(value: string | null): Record<string, unknown> {
  try {
    return value ? (JSON.parse(value) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export type SourceVersionCondition = { sql: string; values: [string, string, number] };
type BeforeConfigWrite = (
  condition: SourceVersionCondition,
) => Promise<{ ok: true; statements: D1PreparedStatement[] } | { ok: false; error: string }>;

async function commitSourceConfig(
  env: Env,
  userId: string,
  sourceId: string,
  version: number,
  config: Record<string, unknown>,
  beforeWrite?: BeforeConfigWrite,
): Promise<PlannerCommandResult> {
  const encoded = await encryptPlannerConfigForWrite(env.DB, env, "sources", userId, sourceId, config);
  const condition: SourceVersionCondition = {
    sql: "EXISTS (SELECT 1 FROM sources WHERE id=? AND user_id=? AND config_version=?)",
    values: [sourceId, userId, version],
  };
  const related = beforeWrite ? await beforeWrite(condition) : { ok: true as const, statements: [] };
  if (!related.ok) return related;
  const update = env.DB.prepare(
    `UPDATE sources SET config_json=?1, planner_conv=?2, planner_enc=?3,
     planner_text_json=?4, planner_text_enc=?5,
      config_version=config_version+1, updated_at=datetime('now')
     WHERE id=?6 AND user_id=?7 AND config_version=?8
     RETURNING id, config_version`,
  ).bind(
    JSON.stringify(encoded.config),
    encoded.plannerConv,
    encoded.plannerEnc,
    encoded.plannerTextJson,
    encoded.plannerTextEnc,
    sourceId,
    userId,
    version,
  );
  // Related INSERTs use the same version guard BEFORE the version changes. A stale snapshot
  // makes every write a no-op; a statement failure rolls the entire batch back.
  const written = await env.DB.batch([...related.statements, update]);
  // D1 may report the last write performed by an AFTER trigger in meta.changes. Cycle sources
  // have a sync trigger, so the returned row is the reliable proof that this guarded UPDATE won.
  return written[written.length - 1]!.results.length === 1
    ? { ok: true, config, configVersion: version + 1 }
    : { ok: false, error: "conflict" };
}

/**
 * Applies TIMETABLE mutations over the newest config read from the database, with optimistic concurrency.
 *
 * Accepts a LIST because the difference between "register my timetable" and "add a class" is only how many rows
 * come together: folding the whole timetable into one read and one write avoids N read/write cycles and N version
 * conflicts. The HTTP route passes a single mutation and nothing changes for it.
 *
 * The business rule stays entirely in `shared/timetableConfig.ts` (the same function the route always used):
 * invalid time range, cycle day out of bounds, duplicate id and slot cap are rejected there, not here, and not in a
 * second validation by the Assistant.
 */
export async function applyTimetableMutations(
  env: Env,
  userId: string,
  sourceId: string,
  mutations: readonly TimetableConfigMutation[],
  beforeWrite?: BeforeConfigWrite,
  expectedConfigVersion?: number,
): Promise<TimetableCommandResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await env.DB.prepare(
      "SELECT * FROM sources WHERE id = ?1 AND user_id = ?2 AND type IN ('cycle','timetable')",
    )
      .bind(sourceId, userId)
      .first<{
        id: string;
        user_id: string;
        config_json: string;
        config_version: number;
        planner_conv: number;
        planner_enc: number;
        planner_text_json: string | null;
        planner_text_enc: string | null;
      }>();
    if (!row) return { ok: false, error: "not_found" };
    if (expectedConfigVersion !== undefined && row.config_version !== expectedConfigVersion)
      return { ok: false, error: "conflict" };

    let config = await decoratePlannerForClient(env.DB, env, "sources", row, safeConfig(row.config_json));
    for (const mutation of mutations) {
      const result = mutateTimetableConfig(config, mutation);
      if (!result.ok) return { ok: false, error: result.error };
      config = result.config;
    }

    const written = await commitSourceConfig(env, userId, sourceId, row.config_version, config, beforeWrite);
    if (written.ok || written.error !== "conflict") return written;
    if (expectedConfigVersion !== undefined) return written;
  }
  return { ok: false, error: "conflict" };
}

export type PlannerCommandResult =
  { ok: true; config: Record<string, unknown>; configVersion: number } | { ok: false; error: string };

/**
 * Applies STUDIES mutations over the newest config read from the database, with optimistic concurrency.
 *
 * Twin of `applyTimetableMutations`, and it moved out of the `PATCH /:id/planner-config` route for the same reason
 * the timetable one did: the Assistant came to need to register a whole semester (subjects plus classes), and the
 * alternative would be a second implementation of the same rule inside it. The rule stays entirely in
 * `shared/plannerConfig.ts`; here lives only the read, the encryption and the version.
 *
 * Accepts a LIST because an academic package is dozens of mutations that need to fit in one read and one write: N
 * cycles would be N version conflicts and N re-reads of encrypted config.
 */
export async function applyPlannerMutations(
  env: Env,
  userId: string,
  sourceId: string,
  mutations: readonly PlannerConfigMutation[],
  beforeWrite?: BeforeConfigWrite,
  expectedConfigVersion?: number,
): Promise<PlannerCommandResult> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const row = await env.DB.prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2 AND type = 'planner'")
      .bind(sourceId, userId)
      .first<{
        id: string;
        user_id: string;
        config_json: string;
        config_version: number;
        planner_conv: number;
        planner_enc: number;
        planner_text_json: string | null;
        planner_text_enc: string | null;
      }>();
    if (!row) return { ok: false, error: "not_found" };
    if (expectedConfigVersion !== undefined && row.config_version !== expectedConfigVersion)
      return { ok: false, error: "conflict" };

    let config = await decoratePlannerForClient(env.DB, env, "sources", row, safeConfig(row.config_json));
    for (const mutation of mutations) {
      const result = mutatePlannerConfig(config, mutation);
      if (!result.ok) return { ok: false, error: result.error };
      config = result.config;
    }

    const written = await commitSourceConfig(env, userId, sourceId, row.config_version, config, beforeWrite);
    if (written.ok || written.error !== "conflict") return written;
    if (expectedConfigVersion !== undefined) return written;
  }
  return { ok: false, error: "conflict" };
}

/** Updates owner-controlled source fields; HTTP and assistant share the same rules. */
export async function updateSourceCommand(
  env: Env,
  userId: string,
  srcId: string,
  body: UpdateSource,
  commit: (statements: D1PreparedStatement[]) => Promise<unknown> = (statements) => env.DB.batch(statements),
): Promise<{ ok: true } | { ok: false; error: "not_found" | "narrow_mutation_required" | "invalid_scenario" }> {
  // Reconfiguring/renaming/reordering/hiding the source is the OWNER's right. A member passes sourceAccess but is
  // not 'owner' → not_found (cannot change the household's source).
  const access = await sourceAccess(env.DB, srcId, userId);
  if (!access || access.role !== "owner") return { ok: false, error: "not_found" };
  for (const categoryId of body.category_ids ?? []) {
    if (
      !(await env.DB.prepare("SELECT id FROM categories WHERE id=?1 AND user_id=?2").bind(categoryId, userId).first())
    )
      return { ok: false, error: "not_found" };
  }

  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;

  if (body.title !== undefined) {
    // 0023: the title is swapped whole (never "partial"): always re-encrypt the 3 fields together, never let `enc`
    // lie about what is actually in the `title` column.
    const t = await encryptTitle(env.DB, env, "sources", userId, srcId, body.title);
    sets.push(`title = ?${n}`);
    vals.push(t.title);
    n++;
    sets.push(`title_enc = ?${n}`);
    vals.push(t.titleEnc);
    n++;
    sets.push(`enc = ?${n}`);
    vals.push(t.enc);
    n++;
  }
  if (body.icon !== undefined) {
    sets.push(`icon = ?${n}`);
    vals.push(body.icon);
    n++;
  }
  if (body.color !== undefined) {
    sets.push(`color = ?${n}`);
    vals.push(body.color);
    n++;
  }
  if (body.position !== undefined) {
    sets.push(`position = ?${n}`);
    vals.push(body.position);
    n++;
  }
  if (body.archived !== undefined) {
    sets.push(body.archived ? "archived_at = COALESCE(archived_at,datetime('now'))" : "archived_at = NULL");
    sets.push(body.archived ? "hidden = 1" : "hidden = 0");
  } else if (body.hidden !== undefined) {
    sets.push(`hidden = CASE WHEN archived_at IS NOT NULL THEN 1 ELSE ?${n} END`);
    vals.push(body.hidden ? 1 : 0);
    n++;
  }
  if (body.config !== undefined) {
    const rowType = await env.DB.prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2")
      .bind(srcId, userId)
      .first<{ id: string; user_id: string; type: string; config_json: string } & PlannerTextRow>();
    if (rowType?.type === "planner" || rowType?.type === "timetable") {
      return { ok: false, error: "narrow_mutation_required" };
    }
    // 0025: if the config brings `sections` (Tasks), separate the label (Class C) from the structure BEFORE
    // storing: the client sends [{id,label}] (same pact as shelves/disciplines); it becomes sections=[ids] in
    // plaintext + the {id:label} map encrypted separately. Any PATCH touching `config.sections` CONVERTS the source
    // to the new format from now on (sections_conv=1), reusing the ids the client already had: that is what makes
    // "rename" safe (the id does not change, only the label in the map) and "remove" clean (the id that vanished
    // from the array simply does not enter the new map). A config without `sections` (most types) is not affected.
    // A Routine can have a timetable. If the config already uses the encrypted map or brings the timetable key, any
    // structural adjustment (e.g. cycle weeks) re-encrypts the timetable along with it, without leaking labels.
    if (
      rowType?.type === "cycle" &&
      rowType.planner_conv !== 1 &&
      Object.prototype.hasOwnProperty.call(body.config, "timetable")
    ) {
      return { ok: false, error: "narrow_mutation_required" };
    }
    // The Routine's broad mutation never writes the timetable: when re-encrypting, it preserves the current version
    // read from D1. So saving another Routine setting does not erase a schedule saved in parallel.
    const currentWithTimetable =
      rowType?.type === "cycle" && rowType.planner_conv === 1
        ? await decoratePlannerForClient(env.DB, env, "sources", rowType, safeConfig(rowType.config_json))
        : null;
    const configWithCurrentTimetable = currentWithTimetable
      ? { ...body.config, timetable: currentWithTimetable.timetable }
      : body.config;
    const timetableWrite =
      rowType?.type === "cycle" && rowType.planner_conv === 1
        ? await encryptPlannerConfigForWrite(env.DB, env, "sources", userId, srcId, configWithCurrentTimetable)
        : null;
    const configAfterTimetable = timetableWrite?.config ?? configWithCurrentTimetable;
    const sectionsWrite = await encryptSectionsForWrite(env.DB, env, "sources", userId, srcId, configAfterTimetable);
    const configToStore = sectionsWrite ? sectionsWrite.config : configAfterTimetable;
    sets.push(`config_json = ?${n}`);
    vals.push(JSON.stringify(configToStore));
    n++;
    if (timetableWrite) {
      sets.push(`planner_conv = ?${n}`);
      vals.push(timetableWrite.plannerConv);
      n++;
      sets.push(`planner_enc = ?${n}`);
      vals.push(timetableWrite.plannerEnc);
      n++;
      sets.push(`planner_text_json = ?${n}`);
      vals.push(timetableWrite.plannerTextJson);
      n++;
      sets.push(`planner_text_enc = ?${n}`);
      vals.push(timetableWrite.plannerTextEnc);
      n++;
    }
    if (sectionsWrite) {
      sets.push(`sections_conv = ?${n}`);
      vals.push(sectionsWrite.sectionsConv);
      n++;
      sets.push(`sections_enc = ?${n}`);
      vals.push(sectionsWrite.sectionsEnc);
      n++;
      sets.push(`sections_label_json = ?${n}`);
      vals.push(sectionsWrite.sectionsLabelJson);
      n++;
      sets.push(`sections_label_enc = ?${n}`);
      vals.push(sectionsWrite.sectionsLabelEnc);
      n++;
    }
  }
  // moving between ROUTINES: validate that the routine belongs to the user (§9) before stamping. null = Rotina 1.
  if (body.scenario_id !== undefined) {
    if (body.scenario_id !== null) {
      const ownsScen = await env.DB.prepare("SELECT 1 FROM scenarios WHERE id = ?1 AND user_id = ?2")
        .bind(body.scenario_id, userId)
        .first();
      if (!ownsScen) return { ok: false, error: "invalid_scenario" };
    }
    sets.push(`scenario_id = ?${n}`);
    vals.push(body.scenario_id);
    n++;
  }

  const statements = [
    env.DB.prepare(`UPDATE sources SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`).bind(
      ...vals,
      srcId,
      userId,
    ),
  ];

  if (body.category_ids !== undefined) {
    statements.push(env.DB.prepare("DELETE FROM source_categories WHERE source_id = ?1").bind(srcId));
    for (let i = 0; i < body.category_ids.length; i++) {
      statements.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO source_categories (source_id, category_id, position) VALUES (?1, ?2, ?3)",
        ).bind(srcId, body.category_ids[i], i),
      );
    }
  }
  // Metadata and category membership describe one change; any failed statement rolls it all back.
  await commit(statements);

  return { ok: true };
}

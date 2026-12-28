import { OWN_EVENTS } from "../lib/agendaEvents";
import type { Env } from "../env";
import type { Source, SourceItem } from "../../shared/types";
import { GLOBAL_SCENARIO_TYPES } from "../../shared/types";
import { SINGLETON_TYPES } from "../../shared/templates";
import { LIMITS } from "../../shared/limits";
import { sourceAccess } from "../lib/access";
import {
  decryptItemFieldsWithDek,
  decryptTitle,
  encryptItemFieldsWithDek,
  encryptSectionLabels,
  encryptTitle,
  newSectionId,
  decorateSectionsForClient,
  decoratePlannerForClient,
  encryptPlannerConfigForWrite,
} from "../lib/sourceCrypto";
import { decryptField, encryptField, getOrCreateDek } from "../lib/contentCrypto";

interface SourceRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  icon: string | null;
  color: string | null;
  config_json: string;
  hidden: number;
  sections_conv: number;
  sections_enc: number;
  sections_label_json: string | null;
  sections_label_enc: string | null;
  planner_conv: number;
  planner_enc: number;
  planner_text_json: string | null;
  planner_text_enc: string | null;
  title_enc: string | null;
  enc: number;
}

interface ItemRow {
  id: string;
  source_id: string;
  user_id: string;
  kind: string | null;
  title: string;
  payload_json: string;
  position: number;
  hidden: number;
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
}

interface CategoryLink {
  category_id: string;
  position: number;
}

export interface CopyEventRow {
  id: string;
  user_id: string;
  source_id: string;
  series_id: string | null;
  title: string;
  location: string | null;
  location_enc: string | null;
  task_source_id: string | null;
  event_kind: string;
  birth_year: number | null;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: number;
  tone: string | null;
  recurrence_json: string | null;
  title_enc: string | null;
  enc: number;
}

export interface CopyExceptionRow {
  id: string;
  user_id: string;
  series_id: string;
  original_date: string;
  action: string;
  payload_json: string;
  title_enc: string | null;
  location_enc: string | null;
  enc: number;
}

export interface CopySourceInput {
  source: SourceRow;
  items: ItemRow[];
  categories: CategoryLink[];
  events: CopyEventRow[];
  exceptions: CopyExceptionRow[];
  toUserId: string;
  toScenarioId: string | null;
  /** Shared sources do not bring category or cross-source links from another account. */
  copyAccountLinks: boolean;
  nextPosition: number;
}

export interface CopySourceOutput {
  source: Source & { items: SourceItem[] };
  statements: D1PreparedStatement[];
  copiedEvents: number;
  copiedExceptions: number;
}

function parseObject(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const COPY_JSON_CHUNK_BYTES = 1_500_000;
const MAX_COPY_BATCH_STATEMENTS = 32;

function bulkInsertStatements(
  db: D1Database,
  table: string,
  columns: string[],
  rows: Record<string, unknown>[],
  orIgnore = false,
): D1PreparedStatement[] {
  if (rows.length === 0) return [];
  const chunks: Record<string, unknown>[][] = [];
  let chunk: Record<string, unknown>[] = [];
  let bytes = 2;
  for (const row of rows) {
    const rowBytes = new TextEncoder().encode(JSON.stringify(row)).byteLength + 1;
    if (chunk.length > 0 && bytes + rowBytes > COPY_JSON_CHUNK_BYTES) {
      chunks.push(chunk);
      chunk = [];
      bytes = 2;
    }
    chunk.push(row);
    bytes += rowBytes;
  }
  if (chunk.length > 0) chunks.push(chunk);

  const select = columns.map((column) => `json_extract(value, '$.${column}')`).join(", ");
  const sql = `INSERT ${orIgnore ? "OR IGNORE " : ""}INTO ${table} (${columns.join(", ")})
               SELECT ${select} FROM json_each(?1)`;
  return chunks.map((rowsInChunk) => db.prepare(sql).bind(JSON.stringify(rowsInChunk)));
}

export type SourceCopyBuildResult =
  | { ok: true; copy: CopySourceOutput }
  | {
      ok: false;
      status: 404 | 409 | 422;
      body: {
        error: "not_found" | "singleton_exists" | "limit_reached" | "copy_too_large";
        limit?: string;
        source_id?: string;
      };
    };

/**
 * Loads and validates a source copy for one destination account. Both the direct duplicate
 * route and copy-by-link acceptance use this path, so limits, singleton rules and encryption
 * cannot drift between the two flows.
 */
export async function buildSourceCopy(
  db: D1Database,
  env: Env,
  sourceId: string,
  toUserId: string,
  accessUserId = toUserId,
): Promise<SourceCopyBuildResult> {
  const access = await sourceAccess(db, sourceId, accessUserId);
  if (!access) return { ok: false, status: 404, body: { error: "not_found" } };

  const source = await db
    .prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2")
    .bind(sourceId, access.ownerId)
    .first<SourceRow>();
  if (!source) return { ok: false, status: 404, body: { error: "not_found" } };

  const count = await db
    .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1")
    .bind(toUserId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.sources) {
    return { ok: false, status: 422, body: { error: "limit_reached", limit: "sources" } };
  }

  const targetUser = await db
    .prepare("SELECT active_scenario_id FROM users WHERE id = ?1")
    .bind(toUserId)
    .first<{ active_scenario_id: string | null }>();
  const targetScenario = GLOBAL_SCENARIO_TYPES.includes(source.type as Source["type"])
    ? null
    : (targetUser?.active_scenario_id ?? null);

  if (SINGLETON_TYPES.includes(source.type as Source["type"])) {
    const existing = await db
      .prepare("SELECT id FROM sources WHERE user_id = ?1 AND type = ?2 AND scenario_id IS ?3 LIMIT 1")
      .bind(toUserId, source.type, targetScenario)
      .first<{ id: string }>();
    if (existing) {
      return {
        ok: false,
        status: 409,
        body: { error: "singleton_exists", source_id: existing.id },
      };
    }
  }

  const next = await db
    .prepare("SELECT COALESCE(MAX(position) + 1, 0) AS pos FROM sources WHERE user_id = ?1")
    .bind(toUserId)
    .first<{ pos: number }>();
  const items = (
    await db
      .prepare("SELECT * FROM source_items WHERE source_id = ?1 AND user_id = ?2 AND hidden = 0 ORDER BY position")
      .bind(sourceId, access.ownerId)
      .all<ItemRow>()
  ).results;
  const copyAccountLinks = access.ownerId === toUserId;
  const categories = copyAccountLinks
    ? (
        await db
          .prepare(
            `SELECT sc.category_id, sc.position
         FROM source_categories sc
         JOIN categories cat ON cat.id = sc.category_id AND cat.user_id = ?2
         WHERE sc.source_id = ?1 ORDER BY sc.position`,
          )
          .bind(sourceId, access.ownerId)
          .all<CategoryLink>()
      ).results
    : [];

  let events: CopyEventRow[] = [];
  let exceptions: CopyExceptionRow[] = [];
  if (source.type === "calendar") {
    events = (
      await db
        .prepare("SELECT * FROM agenda_events WHERE source_id = ?1 AND user_id = ?2 ORDER BY date, start_time")
        .bind(sourceId, access.ownerId)
        .all<CopyEventRow>()
    ).results;
    exceptions = (
      await db
        .prepare(
          `SELECT ax.* FROM agenda_exceptions ax
       WHERE ax.user_id = ?1
         AND EXISTS (
           SELECT 1 FROM agenda_events ae
           WHERE ae.id = ax.series_id AND ae.source_id = ?2 AND ae.user_id = ?1
         )`,
        )
        .bind(access.ownerId, sourceId)
        .all<CopyExceptionRow>()
    ).results;

    const [eventCount, exceptionCount] = await db.batch<{ n: number }>([
      db.prepare(`SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND ${OWN_EVENTS}`).bind(toUserId),
      db.prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1").bind(toUserId),
    ]);
    if ((eventCount.results[0]?.n ?? 0) + events.length > LIMITS.agendaEvents) {
      return { ok: false, status: 422, body: { error: "limit_reached", limit: "agendaEvents" } };
    }
    if ((exceptionCount.results[0]?.n ?? 0) + exceptions.length > LIMITS.agendaExceptions) {
      return { ok: false, status: 422, body: { error: "limit_reached", limit: "agendaExceptions" } };
    }
  }

  const copy = await prepareSourceCopy(db, env, {
    source,
    items,
    categories,
    events,
    exceptions,
    toUserId,
    toScenarioId: targetScenario,
    copyAccountLinks,
    nextPosition: next?.pos ?? 0,
  });
  // D1 batches are atomic, but still share the invocation/query limits. Refuse a pathological
  // payload before writing anything instead of splitting it into partial transactions.
  if (copy.statements.length > MAX_COPY_BATCH_STATEMENTS) {
    return { ok: false, status: 422, body: { error: "copy_too_large" } };
  }
  return { ok: true, copy };
}

/**
 * Prepares an independent source copy. It intentionally does not copy completion rows,
 * memberships or invite links: a copy is a new source owned by the requester.
 */
export async function prepareSourceCopy(db: D1Database, env: Env, input: CopySourceInput): Promise<CopySourceOutput> {
  const { source, toUserId } = input;
  const newSourceId = crypto.randomUUID();
  const rawConfig = parseObject(source.config_json);
  let config = rawConfig;
  let sectionsConv = 0;
  let sectionsEnc = 0;
  let sectionsLabelJson: string | null = null;
  let sectionsLabelEnc: string | null = null;
  let plannerConv = 0;
  let plannerEnc = 0;
  let plannerTextJson: string | null = null;
  let plannerTextEnc: string | null = null;
  const sectionIdMap = new Map<string, string>();
  let clientConfig = config;

  // Section ids are local structure. A copied task board gets fresh ids, while its labels are
  // decrypted from the source owner and encrypted for the new owner.
  if (Array.isArray(rawConfig.sections)) {
    const decoratedConfig = await decorateSectionsForClient(db, env, "sources", source, rawConfig);
    const labels: Record<string, string> = {};
    const ids: string[] = [];
    for (const entry of decoratedConfig.sections as unknown[]) {
      if (!entry || typeof entry !== "object") continue;
      const oldId = (entry as { id?: unknown }).id;
      if (typeof oldId !== "string") continue;
      const newId = newSectionId();
      sectionIdMap.set(oldId, newId);
      ids.push(newId);
      labels[newId] =
        typeof (entry as { label?: unknown }).label === "string" ? (entry as { label: string }).label : oldId;
    }
    config = { ...decoratedConfig, sections: ids };

    for (const linkKey of ["section_links", "section_source_links"] as const) {
      if (!input.copyAccountLinks && linkKey === "section_source_links") {
        delete config[linkKey];
        continue;
      }
      const rawLinks = config[linkKey];
      if (!rawLinks || typeof rawLinks !== "object") continue;
      const remapped: Record<string, unknown> = {};
      for (const [oldKey, value] of Object.entries(rawLinks as Record<string, unknown>)) {
        remapped[sectionIdMap.get(oldKey) ?? oldKey] = value;
      }
      config[linkKey] = remapped;
    }
    if (!input.copyAccountLinks) delete config.section_links;

    const encoded = await encryptSectionLabels(db, env, "sources", toUserId, newSourceId, labels);
    sectionsConv = 1;
    sectionsEnc = encoded.encFlag;
    sectionsLabelJson = encoded.json;
    sectionsLabelEnc = encoded.enc;
    clientConfig = {
      ...config,
      sections: ids.map((id) => ({ id, label: labels[id] ?? id })),
    };
  } else if (!input.copyAccountLinks) {
    // A shared source's category references belong to the other account even when no task
    // sections exist. Do not leave an apparently valid-looking foreign reference behind.
    delete config.section_links;
    delete config.section_source_links;
  }

  // The AAD includes the source id and the DEK belongs to the owner: Studies text always has to be decrypted at the
  // origin and re-encrypted for the new row, even in a copy within the same account.
  if (source.type === "planner" || source.type === "timetable" || source.planner_conv === 1) {
    const decorated = await decoratePlannerForClient(db, env, "sources", source, rawConfig);
    // `config` may already contain remapped section ids. Put back into it only the fields of the structured
    // sidecar, so encrypting does not undo the previous work or reintroduce ids from the origin.
    const combined = { ...config };
    for (const key of ["disciplines", "classes", "timetable", "study_unit_custom", "study_period_custom"] as const) {
      if (Object.prototype.hasOwnProperty.call(decorated, key)) combined[key] = decorated[key];
    }
    const encoded = await encryptPlannerConfigForWrite(db, env, "sources", toUserId, newSourceId, combined);
    config = encoded.config;
    clientConfig = {
      ...clientConfig,
      ...Object.fromEntries(
        ["disciplines", "classes", "timetable", "study_unit_custom", "study_period_custom"]
          .filter((key) => Object.prototype.hasOwnProperty.call(decorated, key))
          .map((key) => [key, decorated[key]]),
      ),
    };
    plannerConv = encoded.plannerConv;
    plannerEnc = encoded.plannerEnc;
    plannerTextJson = encoded.plannerTextJson;
    plannerTextEnc = encoded.plannerTextEnc;
  }

  const sourceTitle = await decryptTitle(db, env, "sources", source);
  const sourceEnc = await encryptTitle(db, env, "sources", toUserId, newSourceId, sourceTitle);
  const scenarioId = GLOBAL_SCENARIO_TYPES.includes(source.type as never) ? null : input.toScenarioId;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO sources (id, user_id, type, title, icon, color, config_json, position, hidden, scenario_id,
                            title_enc, enc, sections_conv, sections_enc, sections_label_json, sections_label_enc,
                            planner_conv, planner_enc, planner_text_json, planner_text_enc)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,0,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)`,
      )
      .bind(
        newSourceId,
        toUserId,
        source.type,
        sourceEnc.title,
        source.icon,
        source.color,
        JSON.stringify(config),
        input.nextPosition,
        scenarioId,
        sourceEnc.titleEnc,
        sourceEnc.enc,
        sectionsConv,
        sectionsEnc,
        sectionsLabelJson,
        sectionsLabelEnc,
        plannerConv,
        plannerEnc,
        plannerTextJson,
        plannerTextEnc,
      ),
  ];

  statements.push(
    ...bulkInsertStatements(
      db,
      "source_categories",
      ["source_id", "category_id", "position"],
      input.categories.map((link) => ({
        source_id: newSourceId,
        category_id: link.category_id,
        position: link.position,
      })),
      true,
    ),
  );

  const copiedItems: SourceItem[] = [];
  const itemRows: Record<string, unknown>[] = [];
  // A source can have hundreds of items. Resolving the two keys once avoids one D1 read per item when encryption is
  // off and reuses the same CryptoKey when it is on.
  const fromDek = await getOrCreateDek(db, env, source.user_id);
  const toDek = toUserId === source.user_id ? fromDek : await getOrCreateDek(db, env, toUserId);
  for (const item of input.items) {
    const plain = await decryptItemFieldsWithDek(item, parseObject(item.payload_json), fromDek);
    const payload = { ...plain.payload };
    if (typeof payload.section === "string" && sectionIdMap.has(payload.section)) {
      payload.section = sectionIdMap.get(payload.section);
    }
    const newItemId = crypto.randomUUID();
    const encoded = await encryptItemFieldsWithDek(toDek, newItemId, plain.title, payload);
    itemRows.push({
      id: newItemId,
      source_id: newSourceId,
      user_id: toUserId,
      kind: item.kind,
      title: encoded.title,
      payload_json: encoded.payloadJson,
      position: item.position,
      hidden: 0,
      created_by: null,
      title_enc: encoded.titleEnc,
      payload_enc: encoded.payloadEnc,
      enc: encoded.enc,
    });
    copiedItems.push({
      id: newItemId,
      source_id: newSourceId,
      user_id: toUserId,
      kind: item.kind,
      title: plain.title,
      payload,
      position: item.position,
      hidden: false,
    });
  }
  statements.push(
    ...bulkInsertStatements(
      db,
      "source_items",
      [
        "id",
        "source_id",
        "user_id",
        "kind",
        "title",
        "payload_json",
        "position",
        "hidden",
        "created_by",
        "title_enc",
        "payload_enc",
        "enc",
      ],
      itemRows,
    ),
  );

  const oldToNewEvent = new Map<string, string>();
  for (const event of input.events) oldToNewEvent.set(event.id, crypto.randomUUID());

  const eventRows: Record<string, unknown>[] = [];
  for (const event of input.events) {
    const newId = oldToNewEvent.get(event.id)!;
    const oldSeriesId = event.series_id ?? event.id;
    const newSeriesId = oldToNewEvent.get(oldSeriesId) ?? newId;
    const title =
      event.enc === 1 && event.title_enc && fromDek
        ? await decryptField(event.title_enc, fromDek, "agenda_events", event.id, "title")
        : event.title;
    const location =
      event.enc === 1 && event.location_enc && fromDek
        ? await decryptField(event.location_enc, fromDek, "agenda_events", event.id, "location")
        : event.location;
    const titleEnc = toDek ? await encryptField(title, toDek, "agenda_events", newId, "title") : null;
    const locationEnc =
      location && toDek ? await encryptField(location, toDek, "agenda_events", newId, "location") : null;
    eventRows.push({
      id: newId,
      user_id: toUserId,
      source_id: newSourceId,
      series_id: newSeriesId,
      title: toDek ? "" : title,
      location: location && toDek ? "" : location,
      location_enc: locationEnc,
      // The copy does not carry a link to a list that still belongs to the other account.
      task_source_id: null,
      event_kind: event.event_kind,
      birth_year: event.birth_year,
      date: event.date,
      start_time: event.start_time,
      end_time: event.end_time,
      all_day: event.all_day,
      tone: event.tone,
      recurrence_json: event.recurrence_json,
      title_enc: titleEnc,
      enc: toDek ? 1 : 0,
    });
  }
  statements.push(
    ...bulkInsertStatements(
      db,
      "agenda_events",
      [
        "id",
        "user_id",
        "source_id",
        "series_id",
        "title",
        "location",
        "location_enc",
        "task_source_id",
        "event_kind",
        "birth_year",
        "date",
        "start_time",
        "end_time",
        "all_day",
        "tone",
        "recurrence_json",
        "title_enc",
        "enc",
      ],
      eventRows,
    ),
  );

  const exceptionRows: Record<string, unknown>[] = [];
  for (const exception of input.exceptions) {
    const seriesId = oldToNewEvent.get(exception.series_id);
    if (!seriesId) continue;
    const payload = parseObject(exception.payload_json);
    const title =
      exception.enc === 1 && exception.title_enc && fromDek
        ? await decryptField(exception.title_enc, fromDek, "agenda_exceptions", exception.id, "title")
        : typeof payload.title === "string"
          ? payload.title
          : null;
    const location =
      exception.enc === 1 && exception.location_enc && fromDek
        ? await decryptField(exception.location_enc, fromDek, "agenda_exceptions", exception.id, "location")
        : typeof payload.location === "string"
          ? payload.location
          : null;
    if (exception.enc === 1 && exception.title_enc && fromDek) delete payload.title;
    if (exception.enc === 1 && exception.location_enc && fromDek) delete payload.location;
    if (title !== null && !toDek) payload.title = title;
    if (location !== null && !toDek) payload.location = location;
    const newId = crypto.randomUUID();
    // The exception AAD is tied to its new row id, so it must be encrypted with that id too.
    const finalTitleEnc =
      title !== null && toDek ? await encryptField(title, toDek, "agenda_exceptions", newId, "title") : null;
    const finalLocationEnc =
      location !== null && toDek ? await encryptField(location, toDek, "agenda_exceptions", newId, "location") : null;
    exceptionRows.push({
      id: newId,
      user_id: toUserId,
      series_id: seriesId,
      original_date: exception.original_date,
      action: exception.action,
      payload_json: JSON.stringify(payload),
      title_enc: finalTitleEnc,
      location_enc: finalLocationEnc,
      enc: (title !== null || location !== null) && toDek ? 1 : 0,
    });
  }
  statements.push(
    ...bulkInsertStatements(
      db,
      "agenda_exceptions",
      ["id", "user_id", "series_id", "original_date", "action", "payload_json", "title_enc", "location_enc", "enc"],
      exceptionRows,
    ),
  );

  return {
    source: {
      id: newSourceId,
      user_id: toUserId,
      type: source.type as Source["type"],
      title: sourceTitle,
      icon: source.icon,
      color: source.color,
      config: clientConfig,
      position: input.nextPosition,
      hidden: false,
      category_ids: input.categories.map((c) => c.category_id),
      scenario_id: scenarioId,
      items: copiedItems,
    },
    statements,
    copiedEvents: input.events.length,
    copiedExceptions: input.exceptions.length,
  };
}

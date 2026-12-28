// worker/lib/sourceCrypto.ts: Class C encryption in sources/source_items/categories/scenarios (docs/ENCRYPTION.md
// v2, slice 4). Same 'server' regime as worker/lib/contentCrypto.ts (agenda_events.title already follows this
// pattern), except that here there are TWO shapes:
//
//  1. Simple field (sources.title, categories.name, scenarios.name): a text column becomes `<column>_enc` + `enc`
//     flag, exactly like agenda_events.title.
//  2. source_items.payload_json: the Worker MUST read/write `dayOffset` in plaintext (routine clone,
//     worker/routes/scenarios.ts materializes `dayOffset` → `date`) and validate `preco`/`qtde` in plaintext
//     (shopping list, worker/routes/sources.ts). The text the PERSON typed inside the payload (task note, workout
//     focus, reading author/module, the body of the "Escrever" page embedded in a source) goes into a separate blob
//     (`payload_enc`), encrypted along with the title (same DEK, same row).
//
// `section` (Tasks) stays OUT of the list of encrypted keys. It has ALWAYS been structural (a REFERENCE), never
// text: until 0025 the value stored there was the section NAME itself (identifier mixed with human label); from
// 0025 on (migrations/0025_tasks_section_id.sql) it is an opaque ID, like `shelves`/`discipline` (which were
// already just references). See the "TASKS: sections by ID" section at the end of this file for the {id, label}
// model and the label encryption.

import type { Env } from "../env";
import { getOrCreateDek, encryptField, decryptField } from "./contentCrypto";

// ── source_items payload_json: separates TEXT (encrypted) from STRUCTURE (stays plaintext) ──
// A closed and small list on purpose: any NEW key added tomorrow falls on the "structure" side by default (it is
// not added here). The safe default is NOT to encrypt by mistake something the Worker needs to read, never the
// opposite. If a new text key appears (e.g. a free-form field in a future source type), it goes into this list
// explicitly.
export const ITEM_TEXT_KEYS = ["note", "focus", "author", "module", "body", "reading_tags"] as const;

/**
 * Removes the TEXT keys (Class C) from the payload. What remains is structure the Worker/client uses to filter,
 * sort or compute (state, tone, date, dow, moment, time, exam, optional, moduleNum, cycle, freq, preco, qtde,
 * dayOffset, shelves, discipline, rev, section; the last two are REFERENCES to something named in config_json, not
 * the name itself). An empty string does not become ciphertext for nothing (nothing to protect) and stays on the
 * plaintext side.
 */
export function splitItemPayload(payload: Record<string, unknown>): {
  clear: Record<string, unknown>;
  text: Record<string, unknown>;
} {
  const clear: Record<string, unknown> = { ...payload };
  const text: Record<string, unknown> = {};
  for (const k of ITEM_TEXT_KEYS) {
    const v = clear[k];
    if ((typeof v === "string" && v !== "") || (k === "reading_tags" && Array.isArray(v))) {
      text[k] = v;
      delete clear[k];
    }
  }
  return { clear, text };
}

/** Rebuilds the payload for the client: structure (always plaintext) + text (decrypted, if any). */
export function mergeItemPayload(
  clear: Record<string, unknown>,
  text: Record<string, unknown>,
): Record<string, unknown> {
  return { ...clear, ...text };
}

interface EncTitleRow {
  id: string;
  user_id: string;
  title: string;
  title_enc: string | null;
  enc: number;
}

/**
 * Decrypts a simple `title` field (sources.title, and by composition categories.name/scenarios.name via decryptName
 * below). The DEK belongs to the row's OWNER (`row.user_id`), never to whoever asks: essential for source sharing
 * (CONTRACTS §9). `table` is the REAL name of the table where the row lives (AAD v2, docs/ENCRYPTION.md item C): it
 * must match the `table` used in `encryptTitle` when encrypting, or GCM rejects it.
 */
export async function decryptTitle(db: D1Database, env: Env, table: string, row: EncTitleRow): Promise<string> {
  if (row.enc !== 1 || !row.title_enc) return row.title;
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return row.title; // CONTENT_KEK removed after encrypting: do not fail the request
  return decryptField(row.title_enc, dek, table, row.id, "title");
}

/** Encrypts a simple `title` for writing. Without a DEK (encryption off), returns the plaintext as usual. */
export async function encryptTitle(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  id: string,
  title: string,
): Promise<{ title: string; titleEnc: string | null; enc: number }> {
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) return { title, titleEnc: null, enc: 0 };
  return { title: "", titleEnc: await encryptField(title, dek, table, id, "title"), enc: 1 };
}

// `categories.name` and `scenarios.name` have the SAME shape as sources.title (a text column + `name_enc` + `enc`).
// Re-exports under the field name to avoid confusion when reading the routes (categories.ts and scenarios.ts keep
// `name`, sources.ts keeps `title`).
export const decryptName = decryptTitle;
export const encryptName = encryptTitle;

interface EncItemRow {
  id: string;
  user_id: string;
  title: string;
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
}

/**
 * Decrypts an item's title + payload text. `clearPayload` is the `payload_json` already parsed by the caller
 * (avoids reparsing). Its structure never changes; only the `ITEM_TEXT_KEYS` keys (if encrypted) are merged back.
 */
export async function decryptItemFields(
  db: D1Database,
  env: Env,
  row: EncItemRow,
  clearPayload: Record<string, unknown>,
): Promise<{ title: string; payload: Record<string, unknown> }> {
  if (row.enc !== 1) return { title: row.title, payload: clearPayload };
  const dek = await getOrCreateDek(db, env, row.user_id);
  return decryptItemFieldsWithDek(row, clearPayload, dek);
}

/** Variant for batch operations that already resolved the DEK once. */
export async function decryptItemFieldsWithDek(
  row: EncItemRow,
  clearPayload: Record<string, unknown>,
  dek: CryptoKey | null,
): Promise<{ title: string; payload: Record<string, unknown> }> {
  if (row.enc !== 1) return { title: row.title, payload: clearPayload };
  if (!dek) return { title: row.title, payload: clearPayload }; // CONTENT_KEK removed: do not fail

  // fixed table: this function ONLY encrypts source_items (AAD v2, docs/ENCRYPTION.md item C).
  const title = row.title_enc ? await decryptField(row.title_enc, dek, "source_items", row.id, "title") : row.title;
  let payload = clearPayload;
  if (row.payload_enc) {
    const text = JSON.parse(await decryptField(row.payload_enc, dek, "source_items", row.id, "payload")) as Record<
      string,
      unknown
    >;
    payload = mergeItemPayload(clearPayload, text);
  }
  return { title, payload };
}

/**
 * Encrypts title + payload for writing. `userId` is always the source OWNER (ownerId resolved by sourceAccess,
 * never whoever is asking, in a shared branch). Without a DEK, returns everything in plaintext (the usual
 * behavior).
 */
export async function encryptItemFields(
  db: D1Database,
  env: Env,
  userId: string,
  id: string,
  title: string,
  payload: Record<string, unknown>,
): Promise<{
  title: string;
  titleEnc: string | null;
  payloadJson: string;
  payloadEnc: string | null;
  enc: number;
}> {
  const dek = await getOrCreateDek(db, env, userId);
  return encryptItemFieldsWithDek(dek, id, title, payload);
}

/** Variant for batch operations that already resolved the DEK once. */
export async function encryptItemFieldsWithDek(
  dek: CryptoKey | null,
  id: string,
  title: string,
  payload: Record<string, unknown>,
): Promise<{
  title: string;
  titleEnc: string | null;
  payloadJson: string;
  payloadEnc: string | null;
  enc: number;
}> {
  if (!dek) {
    return { title, titleEnc: null, payloadJson: JSON.stringify(payload), payloadEnc: null, enc: 0 };
  }
  const { clear, text } = splitItemPayload(payload);
  const payloadEnc =
    Object.keys(text).length > 0 ? await encryptField(JSON.stringify(text), dek, "source_items", id, "payload") : null;
  return {
    title: "",
    titleEnc: await encryptField(title, dek, "source_items", id, "title"),
    payloadJson: JSON.stringify(clear),
    payloadEnc,
    enc: 1,
  };
}

// ── TASKS: sections by ID (migrations/0025_tasks_section_id.sql) ──
//
// config.sections becomes a list of {id, label}: the SAME model shelves/disciplines (Books/Studies) already use.
// `id` is structural: it stays plaintext in `config_json.sections` (array of ids) and is the value stored in each
// item's `payload_json.section`: a REFERENCE, not text, exactly as `shelves`/`discipline` already were. `label` is
// what the person typed: Class C, encrypted separately (never inside `config_json`), in the same title/title_enc
// pattern, except that here it is a whole MAP {id: label} (a source may have several sections), not a single field.
//
// Two sources of truth per row:
//   • `sections_conv` (0/1): has this source ALREADY been converted to the id model? 0 = LEGACY format:
//     `config.sections` are the labels THEMSELVES (string[]), `section_links` is keyed by label, `payload.section`
//     stores the label directly. The reader synthesizes {id: label, label: label} in this case (id === label): the
//     CLIENT never knew the difference, it always saw {id,label}.
//   • `sections_enc` (0/1): ONLY matters when sections_conv=1. 1 = the label map is in `sections_label_enc`
//     (encrypted); 0 = it is in `sections_label_json` (plaintext, encryption off). It is its OWN flag: it never
//     reuses the title's `enc` (see the comment in the migration: they are two different clocks, each advances when
//     ITS field is touched).
//
// The name→id conversion happens on demand: the first PATCH that sends `config.sections` (the updated client always
// sends {id,label}[], so from the first touch the source is already sections_conv=1) OR by the backfill
// (worker/lib/backfill.ts), which converts sources never touched, ALWAYS together with rewriting `payload.section`
// of ALL items of the same source, in the SAME transaction (`db.batch`), so no item is ever left orphaned in a
// section that only half converted.

export const SECTION_ID_PREFIX = "sec_";

/**
 * Opaque section ID: short enough not to bloat `config_json`, long enough (12 hex = 48 bits) for collisions to be
 * negligible within a single source.
 */
export function newSectionId(): string {
  return `${SECTION_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export interface SectionLabelsRow {
  id: string;
  user_id: string;
  sections_conv: number;
  sections_enc: number;
  sections_label_json: string | null;
  sections_label_enc: string | null;
}

/**
 * Decrypts the {id: label} map of Tasks sections. Returns `{}` if the source is still in the legacy format
 * (sections_conv=0: there is no map, labels live DIRECTLY in `config.sections`) or if for some reason the map is
 * missing or does not decrypt (never fails the request, same pact as decryptTitle: a section with no resolved label
 * falls back to the raw id instead of breaking the page).
 */
export async function decryptSectionLabels(
  db: D1Database,
  env: Env,
  table: string,
  row: SectionLabelsRow,
): Promise<Record<string, string>> {
  if (row.sections_conv !== 1) return {};
  if (row.sections_enc !== 1) {
    if (!row.sections_label_json) return {};
    try {
      return JSON.parse(row.sections_label_json) as Record<string, string>;
    } catch {
      return {};
    }
  }
  if (!row.sections_label_enc) return {};
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return {}; // CONTENT_KEK removed after encrypting: do not fail the request
  try {
    const json = await decryptField(row.sections_label_enc, dek, table, row.id, "sections");
    return JSON.parse(json) as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * Encrypts the {id: label} map for writing. Without a DEK, returns plaintext (the usual behavior when encryption is
 * off, same pact as encryptTitle).
 */
export async function encryptSectionLabels(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  id: string,
  labels: Record<string, string>,
): Promise<{ json: string | null; enc: string | null; encFlag: number }> {
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) return { json: JSON.stringify(labels), enc: null, encFlag: 0 };
  return { json: null, enc: await encryptField(JSON.stringify(labels), dek, table, id, "sections"), encFlag: 1 };
}

/**
 * Translates a source's config into the shape the CLIENT has always seen: `sections` as a list of {id,label}. No-op
 * (returns `config` as is) if there is no `sections`, which covers every source that is not `tasks` without
 * checking the type here. `section_links` (link by Area, N17) and `section_source_links` (link by Source, 0020)
 * NEVER need translation on read: they already are (and always were) <section>→<some other id> references. In
 * legacy data the key is the label itself (the same string used in `sections`), so they pass straight through the
 * spread.
 */
export async function decorateSectionsForClient(
  db: D1Database,
  env: Env,
  table: string,
  row: SectionLabelsRow,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(config.sections)) return config;
  if (row.sections_conv !== 1) {
    // legacy: sections[] ARE already the labels. Synthesizes {id,label} with id === label (the client never saw
    // this difference; that is how "rename" and "link by Area" have always worked).
    const names = (config.sections as unknown[]).filter((s): s is string => typeof s === "string");
    return { ...config, sections: names.map((name) => ({ id: name, label: name })) };
  }
  const labels = await decryptSectionLabels(db, env, table, row);
  const ids = (config.sections as unknown[]).filter((s): s is string => typeof s === "string");
  return { ...config, sections: ids.map((id) => ({ id, label: labels[id] ?? id })) };
}

export interface SectionsWriteResult {
  config: Record<string, unknown>;
  sectionsConv: number;
  sectionsEnc: number;
  sectionsLabelJson: string | null;
  sectionsLabelEnc: string | null;
}

/**
 * Takes the config as the CLIENT sends it (sections as [{id,label}]) and returns what to write: `sections` becomes
 * plain ids in plaintext (structure), the id→label map goes off to be encrypted separately. `null` if
 * `config.sections` is not an array: the caller keeps the config as it came, without touching anything about
 * sections (source that is not `tasks`, or a PATCH that did not change sections).
 *
 *  Also accepts a loose string inside the array (the dead template "tasks-board" still seeds `sections: string[]`,
 *  shared/templates.ts, and a direct API call that bypasses the client also lands here, which
 *  tests/sourceLinks.test.ts exercises on purpose): it gets a new id on the spot, just like creating a section now.
 *  Always reusing the `id` sent by the client for existing entries is what makes "rename" safe: the id does not
 *  change, only the `label` in the map, so items keep pointing to the SAME id and are never orphaned.
 *
 *  `section_links` (link by Area) and `section_source_links` (link by Source, 0020) are SIBLING maps keyed by the
 *  SAME section. Remaps both keys to the new id together (otherwise a legacy entry becomes `sections: [new-id]`
 *  with the link still pointing to the OLD name, and the lookup by section in the link never matches again).
 *  Reusing the `id` as the key (entry already in the new format) is an identity: idempotent. A key that matches NO
 *  section in this array is KEPT as is (never deletes a link on its own: calm cascade, same pact as the rest of the
 *  product).
 */
export async function encryptSectionsForWrite(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  rowId: string,
  config: Record<string, unknown>,
): Promise<SectionsWriteResult | null> {
  if (!Array.isArray(config.sections)) return null;
  const ids: string[] = [];
  const labels: Record<string, string> = {};
  const oldKeyToNewId = new Map<string, string>();
  for (const entry of config.sections as unknown[]) {
    if (typeof entry === "string") {
      const id = newSectionId();
      ids.push(id);
      labels[id] = entry;
      oldKeyToNewId.set(entry, id); // legacy: the KEY the sibling maps used was the label itself
    } else if (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
      const id = (entry as { id: string }).id;
      const label = typeof (entry as { label?: unknown }).label === "string" ? (entry as { label: string }).label : "";
      ids.push(id);
      labels[id] = label;
      oldKeyToNewId.set(id, id); // new format: identity (the client already sends the right id)
    }
    // entry with unknown format: ignored (never fails the request over an odd item).
  }
  const nextConfig: Record<string, unknown> = { ...config, sections: ids };
  for (const linkKey of ["section_links", "section_source_links"] as const) {
    const raw = config[linkKey];
    if (!raw || typeof raw !== "object") continue;
    const remapped: Record<string, unknown> = {};
    for (const [oldKey, value] of Object.entries(raw as Record<string, unknown>)) {
      remapped[oldKeyToNewId.get(oldKey) ?? oldKey] = value;
    }
    nextConfig[linkKey] = remapped;
  }
  const enc = await encryptSectionLabels(db, env, table, userId, rowId, labels);
  return {
    config: nextConfig,
    sectionsConv: 1,
    sectionsEnc: enc.encFlag,
    sectionsLabelJson: enc.json,
    sectionsLabelEnc: enc.enc,
  };
}

// ── STRUCTURED CONFIG: text separated from structure (migration 0041) ──

export interface PlannerTextRow {
  id: string;
  user_id: string;
  planner_conv: number;
  planner_enc: number;
  planner_text_json: string | null;
  planner_text_enc: string | null;
}

interface PlannerText {
  disciplines?: Record<string, { label?: string; deadline?: string }>;
  classes?: Record<string, { room?: string; building?: string; teacher?: string }>;
  timetable?: Record<string, { label?: string; detail?: string }>;
  periods?: Record<string, { label?: string }>;
  study_unit_custom?: string;
  study_period_custom?: string;
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : null;

const ownValue = (record: unknown, key: string): unknown => {
  const value = objectValue(record);
  return value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
};

/**
 * Removes from structured configs only the strings of personal expression. IDs, colors, dates, days and times stay
 * in config_json because they are structure used by the engines. Includes Studies and the canonical
 * Routine/timetable grid; the `planner_*` column names remain for compatibility with migration 0041.
 */
export function splitPlannerConfig(config: Record<string, unknown>): {
  clear: Record<string, unknown>;
  text: PlannerText;
} {
  const clear: Record<string, unknown> = { ...config };
  const text: PlannerText = {};

  if (Array.isArray(config.disciplines)) {
    const labels = Object.create(null) as NonNullable<PlannerText["disciplines"]>;
    clear.disciplines = config.disciplines.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const key = typeof entry.key === "string" ? entry.key : "";
      const personal: { label?: string; deadline?: string } = {};
      if (typeof entry.label === "string") personal.label = entry.label;
      if (typeof entry.deadline === "string") personal.deadline = entry.deadline;
      delete next.label;
      delete next.deadline;
      if (key && Object.keys(personal).length > 0) labels[key] = personal;
      return next;
    });
    if (Object.keys(labels).length > 0) text.disciplines = labels;
  }

  if (Array.isArray(config.classes)) {
    const labels = Object.create(null) as NonNullable<PlannerText["classes"]>;
    clear.classes = config.classes.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal: { room?: string; building?: string; teacher?: string } = {};
      for (const key of ["room", "building", "teacher"] as const) {
        if (typeof entry[key] === "string") personal[key] = entry[key] as string;
        delete next[key];
      }
      if (id && Object.keys(personal).length > 0) labels[id] = personal;
      return next;
    });
    if (Object.keys(labels).length > 0) text.classes = labels;
  }

  if (Array.isArray(config.periods)) {
    const labels = Object.create(null) as NonNullable<PlannerText["periods"]>;
    clear.periods = config.periods.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const id = typeof entry.id === "string" ? entry.id : "";
      if (id && typeof entry.label === "string") labels[id] = { label: entry.label };
      delete next.label;
      return next;
    });
    if (Object.keys(labels).length > 0) text.periods = labels;
  }

  if (Array.isArray(config.timetable)) {
    const labels = Object.create(null) as NonNullable<PlannerText["timetable"]>;
    clear.timetable = config.timetable.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const next = { ...entry };
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal: { label?: string; detail?: string } = {};
      for (const key of ["label", "detail"] as const) {
        if (typeof entry[key] === "string") personal[key] = entry[key] as string;
        delete next[key];
      }
      if (id && Object.keys(personal).length > 0) labels[id] = personal;
      return next;
    });
    if (Object.keys(labels).length > 0) text.timetable = labels;
  }

  for (const key of ["study_unit_custom", "study_period_custom"] as const) {
    if (typeof config[key] === "string") text[key] = config[key] as string;
    delete clear[key];
  }
  return { clear, text };
}

export async function decryptPlannerText(
  db: D1Database,
  env: Env,
  table: string,
  row: PlannerTextRow,
): Promise<PlannerText> {
  if (row.planner_conv !== 1) return {};
  if (row.planner_enc !== 1) {
    if (!row.planner_text_json) return {};
    try {
      return JSON.parse(row.planner_text_json) as PlannerText;
    } catch {
      return {};
    }
  }
  if (!row.planner_text_enc) return {};
  // getOrCreateDek stays OUTSIDE the try (same shape as decryptSectionLabels): it throws
  // ContentCryptoUnavailableError on purpose when the KEK has vanished from an account that already encrypted, and
  // worker/index.ts turns that into a 503. Inside the try, the catch below captured that refusal and returned {}:
  // the side text of subject/class/timetable came back EMPTY, indistinguishable from a field the person never
  // filled in. The lower layer's refusal cannot be undone here.
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return {};
  try {
    const json = await decryptField(row.planner_text_enc, dek, table, row.id, "planner_text");
    return JSON.parse(json) as PlannerText;
  } catch {
    return {};
  }
}

export interface PlannerWriteResult {
  config: Record<string, unknown>;
  plannerConv: number;
  plannerEnc: number;
  plannerTextJson: string | null;
  plannerTextEnc: string | null;
}

/**
 * Every structured config write is born already converted. The encrypted JSON is a single map per source, to keep
 * the write atomic with the structure.
 */
export async function encryptPlannerConfigForWrite(
  db: D1Database,
  env: Env,
  table: string,
  userId: string,
  rowId: string,
  config: Record<string, unknown>,
): Promise<PlannerWriteResult> {
  const { clear, text } = splitPlannerConfig(config);
  const json = JSON.stringify(text);
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) {
    return {
      config: clear,
      plannerConv: 1,
      plannerEnc: 0,
      plannerTextJson: json,
      plannerTextEnc: null,
    };
  }
  return {
    config: clear,
    plannerConv: 1,
    plannerEnc: 1,
    plannerTextJson: null,
    plannerTextEnc: await encryptField(json, dek, table, rowId, "planner_text"),
  };
}

export async function decoratePlannerForClient(
  db: D1Database,
  env: Env,
  table: string,
  row: PlannerTextRow,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (row.planner_conv !== 1) return config;
  const text = await decryptPlannerText(db, env, table, row);
  const decorated: Record<string, unknown> = { ...config };

  if (Array.isArray(config.disciplines)) {
    decorated.disciplines = config.disciplines.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const key = typeof entry.key === "string" ? entry.key : "";
      const personal = objectValue(ownValue(text.disciplines, key));
      const label = typeof personal?.label === "string" ? personal.label : key;
      return { ...entry, label, ...(personal ?? {}) };
    });
  }
  if (Array.isArray(config.classes)) {
    decorated.classes = config.classes.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal = objectValue(ownValue(text.classes, id));
      return { ...entry, ...(personal ?? {}) };
    });
  }
  if (Array.isArray(config.periods)) {
    decorated.periods = config.periods.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal = objectValue(ownValue(text.periods, id));
      return { ...entry, label: typeof personal?.label === "string" ? personal.label : id };
    });
  }
  if (Array.isArray(config.timetable)) {
    decorated.timetable = config.timetable.map((raw) => {
      const entry = objectValue(raw);
      if (!entry) return raw;
      const id = typeof entry.id === "string" ? entry.id : "";
      const personal = objectValue(ownValue(text.timetable, id));
      return { ...entry, ...(personal ?? {}) };
    });
  }
  if (typeof text.study_unit_custom === "string") decorated.study_unit_custom = text.study_unit_custom;
  if (typeof text.study_period_custom === "string") decorated.study_period_custom = text.study_period_custom;
  return decorated;
}

/**
 * Single composition for every Source read: first rebuilds Tasks sections, then the structured config texts. Each
 * decorator is a no-op when the row has not been converted yet.
 */
export async function decorateSourceConfigForClient(
  db: D1Database,
  env: Env,
  table: string,
  row: SectionLabelsRow & PlannerTextRow,
  config: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const withSections = await decorateSectionsForClient(db, env, table, row, config);
  return decoratePlannerForClient(db, env, table, row, withSections);
}

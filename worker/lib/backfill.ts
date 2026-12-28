// worker/lib/backfill.ts: backfillUser encrypts ALL Class C data of ONE account that is still plaintext (enc=0)
// (docs/ENCRYPTION.md, pre-production security review).
//
// PURE function (receives only db/env/userId, no dependency on Hono/Context): testable as a unit
// (tests/backfillUser.test.ts) and reusable by TWO callers without duplicating the logic:
//   • worker/routes/encBackfill.ts: POST /api/enc/backfill, scoped to the logged-in account.
//   • worker/workflows/cryptoBackfill.ts: the Workflow that iterates over ALL accounts (triggered only from the
//     CLI, `wrangler workflows trigger`, with no admin HTTP route).
//
// The same pattern for every table: fixed batch, `WHERE enc = 0` guard on the UPDATE (no race: the Worker is the
// ONLY writer of content; a row touched by another request in the meantime is already enc=1 and the UPDATE simply
// does not find it), scoped by user_id (CONTRACTS §9), RESUMABLE (the caller repeats until `remaining` reaches 0:
// each call is idempotent and a batch small enough to fit within D1's 30s limit / the Worker CPU limit).

import type { Env } from "../env";
import { getOrCreateDek, encryptField } from "./contentCrypto";
import {
  encryptTitle,
  encryptName,
  encryptItemFields,
  encryptSectionLabels,
  encryptPlannerConfigForWrite,
  newSectionId,
} from "./sourceCrypto";

const BATCH = 25;

const safeParse = (s: string): Record<string, unknown> => {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};

export interface BackfillResult {
  converted: number;
  remaining: number;
  by_table: { converted: Record<string, number>; remaining: Record<string, number> };
}

/**
 * Converts one BATCH (per table) of `userId`'s legacy data. Returns `{ disabled: true }` without touching the
 * database when encryption is off for this instance (no CONTENT_KEK): the same contract as the backfill routes (422
 * "encryption_disabled" for the HTTP caller). If encryption is MANDATORY (`active`) and the KEK is gone,
 * `getOrCreateDek` throws `ContentCryptoUnavailableError` (propagates to the caller: never pretend it converted).
 */
export async function backfillUser(
  db: D1Database,
  env: Env,
  userId: string,
): Promise<BackfillResult | { disabled: true }> {
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) return { disabled: true };

  const converted: Record<string, number> = {};
  const remaining: Record<string, number> = {};
  for (const [table, field] of [
    ["assistant_runs", "checkpoint"],
    ["assistant_project_contexts", "content"],
    ["assistant_attachments", "content"],
  ] as const) {
    const rows = await db
      .prepare("SELECT id," + field + " value FROM " + table + " WHERE user_id=?1 AND enc=0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; value: string }>();
    let count = 0;
    for (const row of rows.results) {
      const encrypted = await encryptField(row.value, dek, table, row.id, field);
      const result = await db
        .prepare(
          "UPDATE " +
            table +
            " SET " +
            field +
            "='{}'," +
            field +
            "_enc=?1,enc=1 WHERE user_id=?2 AND id=?3 AND enc=0 AND " +
            field +
            "=?4",
        )
        .bind(encrypted, userId, row.id, row.value)
        .run();
      count += result.meta.changes;
    }
    converted[table] = count;
    remaining[table] =
      (
        await db
          .prepare("SELECT COUNT(*) n FROM " + table + " WHERE user_id=?1 AND enc=0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- note_pages (title + body) ---
  {
    const batch = await db
      .prepare("SELECT id, title, body FROM note_pages WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string; body: string }>();
    let n = 0;
    for (const row of batch.results) {
      const titleEnc = await encryptField(row.title, dek, "note_pages", row.id, "title");
      const bodyEnc = await encryptField(row.body, dek, "note_pages", row.id, "body");
      const res = await db
        .prepare(
          `UPDATE note_pages SET title = '', body = '', title_enc = ?1, body_enc = ?2, enc = 1, enc_mode = 'server'
           WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
        )
        .bind(titleEnc, bodyEnc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.note_pages = n;
    remaining.note_pages =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- agenda_events (title) ---
  {
    const batch = await db
      .prepare("SELECT id, title, location FROM agenda_events WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string; location: string | null }>();
    let n = 0;
    for (const row of batch.results) {
      const titleEnc = await encryptField(row.title, dek, "agenda_events", row.id, "title");
      const locationEnc = row.location
        ? await encryptField(row.location, dek, "agenda_events", row.id, "location")
        : null;
      const res = await db
        .prepare(
          `UPDATE agenda_events SET title = '', title_enc = ?1,
                  location = CASE WHEN location IS NULL THEN NULL ELSE '' END, location_enc = ?2, enc = 1
                  WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
        )
        .bind(titleEnc, locationEnc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.agenda_events = n;
    remaining.agenda_events =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- agenda_exceptions ("this day only" title, inside payload_json) ---
  {
    const batch = await db
      .prepare(
        "SELECT id, payload_json FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify' LIMIT ?2",
      )
      .bind(userId, BATCH)
      .all<{ id: string; payload_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const parsed = safeParse(row.payload_json);
      let titleEnc: string | null = null;
      let locationEnc: string | null = null;
      let restPayload: Record<string, unknown> = parsed;
      if (typeof parsed.title === "string" || typeof parsed.location === "string") {
        const { title, location, ...rest } = parsed;
        if (typeof title === "string") titleEnc = await encryptField(title, dek, "agenda_exceptions", row.id, "title");
        if (typeof location === "string" && location.trim())
          locationEnc = await encryptField(location.trim(), dek, "agenda_exceptions", row.id, "location");
        restPayload = rest;
        if (location === null || location === "") restPayload.location = null;
      }
      // marks enc=1 even with no title to move (rare anomaly): the batch always ADVANCES.
      const res = await db
        .prepare(
          `UPDATE agenda_exceptions SET payload_json = ?1, title_enc = ?2, location_enc = ?3, enc = 1
                  WHERE id = ?4 AND user_id = ?5 AND enc = 0`,
        )
        .bind(JSON.stringify(restPayload), titleEnc, locationEnc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.agenda_exceptions = n;
    remaining.agenda_exceptions =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify'")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- sources (title) ---
  {
    const batch = await db
      .prepare("SELECT id, title FROM sources WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptTitle(db, env, "sources", userId, row.id, row.title);
      const res = await db
        .prepare("UPDATE sources SET title = ?1, title_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5 AND enc = 0")
        .bind(enc.title, enc.titleEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.sources = n;
    remaining.sources =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- source_items (title + the TEXT of the payload) ---
  {
    const batch = await db
      .prepare("SELECT id, title, payload_json FROM source_items WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string; payload_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptItemFields(db, env, userId, row.id, row.title, safeParse(row.payload_json));
      const res = await db
        .prepare(
          `UPDATE source_items SET title = ?1, payload_json = ?2, title_enc = ?3, payload_enc = ?4, enc = ?5
           WHERE id = ?6 AND user_id = ?7 AND enc = 0`,
        )
        .bind(enc.title, enc.payloadJson, enc.titleEnc, enc.payloadEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.source_items = n;
    remaining.source_items =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM source_items WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- tasks_sections (migrations/0025): sections[]/section_links from NAME → to ID ---
  // Legacy source (sections_conv=0): `config.sections` are the labels THEMSELVES, `section_links` is keyed by
  // label, and each item's `payload.section` stores the label directly: the last pending item documented in 0023
  // (worker/lib/sourceCrypto.ts). Unlike the other tables in this function (`WHERE enc = 0` guard), the guard here
  // is `WHERE sections_conv = 0`: these are TWO independent columns (and two clocks) on the same row, so the title
  // may already be encrypted while the sections are not yet converted, or vice versa.
  //
  // The source + ALL its items convert in the SAME TRANSACTION (`db.batch`): if the source converted and half the
  // items were left behind (or vice versa), the person's Tasks board would half lose the item↔section link, which
  // is not acceptable. Rewriting `payload.section` needs no DEK and decrypts nothing: `section` has always been
  // structural (it stays plaintext even when the item title/note are encrypted, see ITEM_TEXT_KEYS).
  {
    const batch = await db
      .prepare(
        "SELECT id, config_json FROM sources WHERE user_id = ?1 AND type = 'tasks' AND sections_conv = 0 LIMIT ?2",
      )
      .bind(userId, BATCH)
      .all<{ id: string; config_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const config = safeParse(row.config_json);
      const names = Array.isArray(config.sections)
        ? (config.sections as unknown[]).filter((x): x is string => typeof x === "string")
        : [];
      // source with no section yet (common: a newly created Tasks): mark it converted with no further work, so this
      // batch never re-examines it (idempotent, always ADVANCES).
      if (names.length === 0) {
        const res = await db
          .prepare("UPDATE sources SET sections_conv = 1 WHERE id = ?1 AND user_id = ?2 AND sections_conv = 0")
          .bind(row.id, userId)
          .run();
        if (res.meta.changes > 0) n++;
        continue;
      }

      const nameToId = new Map<string, string>();
      for (const name of names) if (!nameToId.has(name)) nameToId.set(name, newSectionId());
      const ids = names.map((name) => nameToId.get(name)!);
      const labels: Record<string, string> = {};
      for (const [name, id] of nameToId) labels[id] = name;

      // section_links (link by Area) and section_source_links (link by Source, 0020) are SIBLING maps keyed by the
      // SAME name: both are remapped together, otherwise the link keeps pointing to the old name after `sections`
      // has become ids (same rule as encryptSectionsForWrite).
      const nextConfig: Record<string, unknown> = { ...config, sections: ids };
      for (const linkKey of ["section_links", "section_source_links"] as const) {
        const raw = config[linkKey];
        if (!raw || typeof raw !== "object") continue;
        const idLinks: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
          const id = nameToId.get(name);
          idLinks[id ?? name] = value; // orphan key (no longer any section): keep as is
        }
        nextConfig[linkKey] = idLinks;
      }

      const enc = await encryptSectionLabels(db, env, "sources", userId, row.id, labels);

      const itemRows = await db
        .prepare("SELECT id, payload_json FROM source_items WHERE source_id = ?1")
        .bind(row.id)
        .all<{ id: string; payload_json: string }>();

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(
            `UPDATE sources SET config_json = ?1, sections_conv = 1, sections_enc = ?2,
                  sections_label_json = ?3, sections_label_enc = ?4
           WHERE id = ?5 AND user_id = ?6 AND sections_conv = 0`,
          )
          .bind(JSON.stringify(nextConfig), enc.encFlag, enc.json, enc.enc, row.id, userId),
      ];
      for (const it of itemRows.results) {
        const payload = safeParse(it.payload_json);
        const name = payload.section;
        if (typeof name === "string" && nameToId.has(name)) {
          payload.section = nameToId.get(name);
          stmts.push(
            db
              .prepare("UPDATE source_items SET payload_json = ?1 WHERE id = ?2 AND source_id = ?3")
              .bind(JSON.stringify(payload), it.id, row.id),
          );
        }
      }
      await db.batch(stmts); // ATOMIC: the source + all its items, together or nothing
      n++;
    }
    converted.tasks_sections = n;
    remaining.tasks_sections =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'tasks' AND sections_conv = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- planner config (subjects, room/teacher and custom names) ---
  // The timetable structure stays in config_json. Only the strings written by the person move to the encrypted map;
  // its own guard keeps this clock independent from the title/section encryption.
  {
    const batch = await db
      .prepare(
        "SELECT id, config_json FROM sources WHERE user_id = ?1 AND type = 'planner' AND planner_conv = 0 LIMIT ?2",
      )
      .bind(userId, BATCH)
      .all<{ id: string; config_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const encoded = await encryptPlannerConfigForWrite(
        db,
        env,
        "sources",
        userId,
        row.id,
        safeParse(row.config_json),
      );
      const result = await db
        .prepare(
          `UPDATE sources
         SET config_json = ?1, planner_conv = ?2, planner_enc = ?3,
             planner_text_json = ?4, planner_text_enc = ?5
         WHERE id = ?6 AND user_id = ?7 AND planner_conv = 0`,
        )
        .bind(
          JSON.stringify(encoded.config),
          encoded.plannerConv,
          encoded.plannerEnc,
          encoded.plannerTextJson,
          encoded.plannerTextEnc,
          row.id,
          userId,
        )
        .run();
      if (result.meta.changes > 0) n++;
    }
    converted.planner_config = n;
    remaining.planner_config =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'planner' AND planner_conv = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- categories (name) ---
  {
    const batch = await db
      .prepare("SELECT id, name FROM categories WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; name: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptName(db, env, "categories", userId, row.id, row.name);
      const res = await db
        .prepare("UPDATE categories SET name = ?1, name_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5 AND enc = 0")
        .bind(enc.title, enc.titleEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.categories = n;
    remaining.categories =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- scenarios (name) ---
  {
    const batch = await db
      .prepare("SELECT id, name FROM scenarios WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; name: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptName(db, env, "scenarios", userId, row.id, row.name);
      const res = await db
        .prepare("UPDATE scenarios SET name = ?1, name_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5 AND enc = 0")
        .bind(enc.title, enc.titleEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.scenarios = n;
    remaining.scenarios =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM scenarios WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  const totalConverted = Object.values(converted).reduce((a, b) => a + b, 0);
  const totalRemaining = Object.values(remaining).reduce((a, b) => a + b, 0);

  return { converted: totalConverted, remaining: totalRemaining, by_table: { converted, remaining } };
}

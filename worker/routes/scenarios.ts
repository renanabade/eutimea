// worker/routes/scenarios.ts: SWAPPABLE ROUTINES (routine profiles). user_id scope on every query. "Routine 1" is
// IMPLICIT (scenario_id NULL / active NULL) and never has a row here: the list returns only the EXTRA routines the
// person created. Switching the active one is a lens; nothing about sources moves (the client filters, like
// `hidden`). Deleting a routine returns its exclusive sources to Routine 1 (NULL).

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings, Env } from "../env";
import {
  decryptTitle,
  encryptTitle,
  decryptItemFields,
  encryptItemFields,
  decryptName,
  encryptName,
  decryptSectionLabels,
  encryptSectionLabels,
  newSectionId,
  decoratePlannerForClient,
  encryptPlannerConfigForWrite,
} from "../lib/sourceCrypto";
import { createScenarioSchema, renameScenarioSchema, setActiveScenarioSchema } from "../../shared/schemas";
import { GLOBAL_SCENARIO_TYPES } from "../../shared/types";
import { LIMITS } from "../../shared/limits";
import { remapClonedSectionLinks } from "../sources/links";

const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return isoOf(d);
};
const safeParse = (s: string): Record<string, unknown> => {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};
// Writes a materialized planner to the REAL account (POST / cloning 'duplicate'), with no UTC guess: a wrong guess
// would materialize deadlines on the wrong day, silently, inside data the person then owns. The client
// (src/lib/scenarios.ts useCreateScenario) always sends `today`; absence here is an explicit 422
// ("today_required"), never a guess turned into real data.
const todayOf = (c: { req: { valid: (k: "json") => { today?: string } } }): string | null => {
  const t = c.req.valid("json").today;
  return t && /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
};

// 0023: the encryption columns travel along (every SELECT here is `SELECT *`) because the clone needs to DECRYPT at
// the origin before re-encrypting at the destination, see cloneStmts.
interface SrcRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  icon: string | null;
  color: string | null;
  config_json: string;
  position: number;
  scenario_id: string | null;
  title_enc: string | null;
  enc: number;
  // 0025: Tasks sections by ID travel along (always SELECT *) so the clone can decrypt the label at the ORIGIN (see
  // cloneStmts).
  sections_conv: number;
  sections_enc: number;
  sections_label_json: string | null;
  sections_label_enc: string | null;
  planner_conv: number;
  planner_enc: number;
  planner_text_json: string | null;
  planner_text_enc: string | null;
}
interface ItRow {
  id: string;
  source_id: string;
  user_id: string;
  kind: string | null;
  title: string;
  payload_json: string;
  position: number;
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
}
interface CatLink {
  source_id: string;
  category_id: string;
  position: number;
}

export const scenarioRoutes = new Hono<AppBindings>();

/**
 * Clones a set of sources (+ items + Area links) into the user's account, stamping the toScenario routine. Skips
 * GLOBAL types (calendar/note are global, they do not belong to a routine) and materializes planner dates
 * (dayOffset→date).
 *
 *  Areas: `categories` does NOT have scenario_id. An Area is global to the account and spans routines, so the links
 *  are recreated pointing to the SAME Area. Without this the duplicated source was born loose at the root and the
 *  new routine came out disorganized, while the promise of the feature is precisely "the same routine, another
 *  lens".
 */
async function cloneStmts(
  db: D1Database,
  env: Env,
  srcs: SrcRow[],
  itemsBySrc: Map<string, ItRow[]>,
  toUserId: string,
  toScenario: string,
  today: string,
  links: CatLink[] = [],
) {
  const stmts: D1PreparedStatement[] = [];
  const srcMap = new Map<string, string>();
  const nextPos = srcs.length;
  // Reserves all IDs before serializing any config. A board may point to a source that appears after it in `srcs`;
  // building the map inside the loop made the result depend on `position` and left the old value in
  // section_source_links.
  const cloneableSources = srcs.filter((source) => !GLOBAL_SCENARIO_TYPES.includes(source.type as never));
  for (const source of cloneableSources) srcMap.set(source.id, crypto.randomUUID());
  // 0023: cloning with encryption: NEVER copy `title_enc` to the new id. The payload AAD binds the ciphertext to
  // `<rowId>:<field>:1`, so the same blob in a row with a different id is undecryptable. Copying raw `title` does
  // not work either: in an encrypted row it is EMPTY (the text lives in _enc). The right way is to decrypt at the
  // ORIGIN (the owner's DEK there: `s.user_id`/`it.user_id`) and re-encrypt at the DESTINATION (DEK of `toUserId`,
  // new id). `for...of` because this is asynchronous: the earlier `forEach` did not know how to wait.
  for (const s of cloneableSources) {
    const newId = srcMap.get(s.id)!;
    const sourceConfig =
      s.type === "planner" || s.type === "timetable" || s.planner_conv === 1
        ? await decoratePlannerForClient(db, env, "sources", s, safeParse(s.config_json))
        : safeParse(s.config_json);
    let config = sourceConfig;
    if (Array.isArray(config.disciplines)) {
      config.disciplines = (config.disciplines as Record<string, unknown>[]).map((d) => {
        if (typeof d.dueOffset === "number") {
          const { dueOffset, ...rest } = d;
          return { ...rest, due: addDays(today, dueOffset as number) };
        }
        return d;
      });
    }
    // 0025: Tasks: the section ID cannot cross to a new row (join key of a source that did not exist yet). Decrypts
    // the label at the ORIGIN (or uses the name itself, if the source there is still legacy) and generates NEW IDs
    // for the destination. The cloned source is ALWAYS born converted (sections_conv=1): never perpetuates the
    // legacy format in a new row, even with mode='duplicate' cloning something the account itself never converted.
    // `sectionIdMap` (name/old id → new id) also fixes `payload.section` of the items right below.
    let sectionIdMap: Map<string, string> | null = null;
    let sectionsEnc: { json: string | null; enc: string | null; encFlag: number } | null = null;
    if (Array.isArray(config.sections)) {
      const oldLabels = s.sections_conv === 1 ? await decryptSectionLabels(db, env, "sources", s) : null;
      const oldIds = (config.sections as unknown[]).filter((x): x is string => typeof x === "string");
      sectionIdMap = new Map();
      const newIds: string[] = [];
      const newLabels: Record<string, string> = {};
      for (const oldId of oldIds) {
        const label = oldLabels ? (oldLabels[oldId] ?? oldId) : oldId; // legacy: old id === the label itself
        const freshId = newSectionId();
        sectionIdMap.set(oldId, freshId);
        newIds.push(freshId);
        newLabels[freshId] = label;
      }
      config.sections = newIds;
      // Same account (`duplicate`): an external target stays valid.
      remapClonedSectionLinks(config, sectionIdMap, srcMap, s.user_id === toUserId);
      sectionsEnc = await encryptSectionLabels(db, env, "sources", toUserId, newId, newLabels);
    }
    const plannerWrite =
      s.type === "planner" || s.type === "timetable" || s.planner_conv === 1
        ? await encryptPlannerConfigForWrite(db, env, "sources", toUserId, newId, config)
        : null;
    if (plannerWrite) config = plannerWrite.config;
    const srcPlainTitle = await decryptTitle(db, env, "sources", s);
    const srcEnc = await encryptTitle(db, env, "sources", toUserId, newId, srcPlainTitle);
    stmts.push(
      db
        .prepare(
          `INSERT INTO sources (id, user_id, type, title, icon, color, config_json, position, scenario_id, title_enc, enc,
                               sections_conv, sections_enc, sections_label_json, sections_label_enc,
                               planner_conv, planner_enc, planner_text_json, planner_text_enc)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)`,
        )
        .bind(
          newId,
          toUserId,
          s.type,
          srcEnc.title,
          s.icon,
          s.color,
          JSON.stringify(config),
          s.position + nextPos,
          toScenario,
          srcEnc.titleEnc,
          srcEnc.enc,
          sectionIdMap ? 1 : 0,
          sectionsEnc?.encFlag ?? 0,
          sectionsEnc?.json ?? null,
          sectionsEnc?.enc ?? null,
          plannerWrite?.plannerConv ?? 0,
          plannerWrite?.plannerEnc ?? 0,
          plannerWrite?.plannerTextJson ?? null,
          plannerWrite?.plannerTextEnc ?? null,
        ),
    );
    for (const it of itemsBySrc.get(s.id) ?? []) {
      const plain = await decryptItemFields(db, env, it, safeParse(it.payload_json));
      const payload = plain.payload;
      if (typeof payload.dayOffset === "number") {
        payload.date = addDays(today, payload.dayOffset);
        delete payload.dayOffset;
      }
      // 0025: payload.section points to a section: remap to the NEW id of the cloned source.
      if (sectionIdMap && typeof payload.section === "string" && sectionIdMap.has(payload.section)) {
        payload.section = sectionIdMap.get(payload.section);
      }
      const itemId = crypto.randomUUID();
      const itemTitle = plain.title;
      const itEnc = await encryptItemFields(db, env, toUserId, itemId, itemTitle, payload);
      stmts.push(
        db
          .prepare(
            "INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position, title_enc, payload_enc, enc) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
          )
          .bind(
            itemId,
            newId,
            toUserId,
            it.kind,
            itEnc.title,
            itEnc.payloadJson,
            it.position,
            itEnc.titleEnc,
            itEnc.payloadEnc,
            itEnc.enc,
          ),
      );
    }
  }
  // source↔Area links: only those of the sources actually cloned (global ones were left out).
  for (const l of links) {
    const newSrc = srcMap.get(l.source_id);
    // same account: the Area is the same row, point straight to the original id.
    const newCat = l.category_id;
    if (newSrc && newCat) {
      stmts.push(
        db
          .prepare("INSERT INTO source_categories (source_id, category_id, position) VALUES (?1,?2,?3)")
          .bind(newSrc, newCat, l.position),
      );
    }
  }
  return { stmts, srcMap };
}

async function fetchWithItems(db: D1Database, userId: string, scenarioFilter: string | null) {
  // scenarioFilter: null = a Rotina 1 base (scenario_id IS NULL); string = aquela rotina.
  const srcRes = await db
    .prepare("SELECT * FROM sources WHERE user_id = ?1 AND hidden = 0 AND scenario_id IS ?2 ORDER BY position")
    .bind(userId, scenarioFilter)
    .all<SrcRow>();
  const srcs = srcRes.results;
  const itemsBySrc = new Map<string, ItRow[]>();
  if (srcs.length) {
    // Subquery against THE SAME sources (same user_id + scenario) instead of one placeholder per id: with
    // LIMITS.sources = 200 a list of ids would exceed D1's ~100 parameter cap (→ 500). The subquery is equivalent
    // (the `srcs` above is already this set) and binds no id: no cap.
    const itRes = await db
      .prepare(
        `SELECT * FROM source_items
       WHERE user_id = ?1 AND hidden = 0
         AND source_id IN (SELECT id FROM sources WHERE user_id = ?1 AND hidden = 0 AND scenario_id IS ?2)
       ORDER BY position`,
      )
      .bind(userId, scenarioFilter)
      .all<ItRow>();
    for (const it of itRes.results) {
      const l = itemsBySrc.get(it.source_id) ?? [];
      l.push(it);
      itemsBySrc.set(it.source_id, l);
    }
  }
  // Area links of the SAME sources: same subquery, for the same reason (D1 parameter cap).
  const linkRes = srcs.length
    ? await db
        .prepare(
          `SELECT sc.source_id, sc.category_id, sc.position FROM source_categories sc
         WHERE sc.source_id IN (SELECT id FROM sources WHERE user_id = ?1 AND hidden = 0 AND scenario_id IS ?2)`,
        )
        .bind(userId, scenarioFilter)
        .all<CatLink>()
    : null;
  return { srcs, itemsBySrc, links: linkRes?.results ?? [] };
}

// GET /: the user's EXTRA routines (the base Routine 1 is implicit, not listed here).
scenarioRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const rows = await c.env.DB.prepare(
    "SELECT id, user_id, name, name_enc, enc, position FROM scenarios WHERE user_id = ?1 ORDER BY position",
  )
    .bind(userId)
    .all<{ id: string; user_id: string; name: string; name_enc: string | null; enc: number; position: number }>();
  // 0023: the name is Class C: decrypted per row (same title/title_enc adapter as categories.ts).
  const scenarios = await Promise.all(
    rows.results.map(async (r) => ({
      id: r.id,
      user_id: r.user_id,
      position: r.position,
      name: await decryptName(c.env.DB, c.env, "scenarios", {
        id: r.id,
        user_id: r.user_id,
        title: r.name,
        title_enc: r.name_enc,
        enc: r.enc,
      }),
    })),
  );
  return c.json({ scenarios });
});

// POST /: creates a routine (blank | duplicate) and makes it ACTIVE.
scenarioRoutes.post("/", zValidator("json", createScenarioSchema), async (c) => {
  const userId = c.var.userId;
  const { name, mode } = c.req.valid("json");
  const today = todayOf(c);
  if (!today) return c.json({ error: "today_required" }, 422);

  const agg = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(MAX(position) + 1, 0) AS pos FROM scenarios WHERE user_id = ?1",
  )
    .bind(userId)
    .first<{ n: number; pos: number }>();
  if ((agg?.n ?? 0) >= LIMITS.scenarios) return c.json({ error: "limit_reached", limit: "scenarios" }, 422);

  const scenId = crypto.randomUUID();
  // 0023: the routine name is Class C: born encrypted if encryption is on.
  const nameEnc = await encryptName(c.env.DB, c.env, "scenarios", userId, scenId, name.trim());
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      "INSERT INTO scenarios (id, user_id, name, position, name_enc, enc) VALUES (?1,?2,?3,?4,?5,?6)",
    ).bind(scenId, userId, nameEnc.title, agg?.pos ?? 0, nameEnc.titleEnc, nameEnc.enc),
  ];

  if (mode === "duplicate") {
    // clones the current ACTIVE routine (the sources the person sees now), with the Areas they live in. The links
    // point to the SAME Areas (which are global to the account).
    const u = await c.env.DB.prepare("SELECT active_scenario_id FROM users WHERE id = ?1")
      .bind(userId)
      .first<{ active_scenario_id: string | null }>();
    const { srcs, itemsBySrc, links } = await fetchWithItems(c.env.DB, userId, u?.active_scenario_id ?? null);
    const { stmts: cloneS } = await cloneStmts(c.env.DB, c.env, srcs, itemsBySrc, userId, scenId, today, links);
    stmts.push(...cloneS);
  }
  // 'blank' clones nothing: the routine is born empty (the cold Today = "build the travel one")

  stmts.push(c.env.DB.prepare("UPDATE users SET active_scenario_id = ?1 WHERE id = ?2").bind(scenId, userId));
  await c.env.DB.batch(stmts);
  return c.json({ scenario: { id: scenId, user_id: userId, name: name.trim(), position: agg?.pos ?? 0 } }, 201);
});

// PATCH /:id: rename.
scenarioRoutes.patch("/:id", zValidator("json", renameScenarioSchema), async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const { name } = c.req.valid("json");
  // 0023: renaming replaces the whole name: re-encrypts the 3 fields together (same pact as categories.ts).
  const nameEnc = await encryptName(c.env.DB, c.env, "scenarios", userId, id, name.trim());
  const r = await c.env.DB.prepare(
    "UPDATE scenarios SET name = ?1, name_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5",
  )
    .bind(nameEnc.title, nameEnc.titleEnc, nameEnc.enc, id, userId)
    .run();
  if (!r.meta.changes) return c.json({ error: "not_found" }, 404);
  return c.json({ id, name: name.trim() });
});

// DELETE /:id: deletes the routine. Its EXCLUSIVE sources GO BACK to Routine 1 (scenario_id = NULL), nothing
// disappears (hard deploy-safety rule). If it was the active one, goes back to Routine 1.
scenarioRoutes.delete("/:id", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const owns = await c.env.DB.prepare("SELECT 1 FROM scenarios WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first();
  if (!owns) return c.json({ error: "not_found" }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE sources SET scenario_id = NULL WHERE user_id = ?1 AND scenario_id = ?2").bind(userId, id),
    c.env.DB.prepare("UPDATE users SET active_scenario_id = NULL WHERE id = ?1 AND active_scenario_id = ?2").bind(
      userId,
      id,
    ),
    c.env.DB.prepare("DELETE FROM scenarios WHERE id = ?1 AND user_id = ?2").bind(id, userId),
  ]);
  return c.json({ deleted: true });
});

// PATCH /active: switches the ACTIVE routine (null = Routine 1). Validates that the routine belongs to the user.
scenarioRoutes.patch("/active/set", zValidator("json", setActiveScenarioSchema), async (c) => {
  const userId = c.var.userId;
  const { scenario_id } = c.req.valid("json");
  if (scenario_id !== null) {
    const owns = await c.env.DB.prepare("SELECT 1 FROM scenarios WHERE id = ?1 AND user_id = ?2")
      .bind(scenario_id, userId)
      .first();
    if (!owns) return c.json({ error: "not_found" }, 404);
  }
  await c.env.DB.prepare("UPDATE users SET active_scenario_id = ?1 WHERE id = ?2").bind(scenario_id, userId).run();
  return c.json({ active_scenario_id: scenario_id });
});

// worker/routes/sources.ts: reading the user's sources (with items) for Today/Areas. user_id scope on EVERY query
// (CONTRACTS §9). ALSO returns hidden ones (hidden=1): hiding is reversible, and the UI does the filtering (Areas
// shows hidden ones in edit mode to unhide; Today engines already ignore hidden). Filtering here made "hide" a
// one-way door.

import { RETIRED_SOURCE_TYPES } from "../../shared/retiredTools";
import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { requestIdentity } from "../lib/requestIdentity";
import type { Env } from "../env";
import type { AppBindings } from "../env";
import type { Locale, Source, SourceItem, SourceType } from "../../shared/types";
import {
  addItemSchema,
  createSourceSchema,
  updateSourceSchema,
  updateItemSchema,
  fromTemplateSchema,
  seedWorkoutSchema,
  plannerConfigMutationSchema,
  timetableConfigMutationSchema,
} from "../../shared/schemas";
import { getTemplate, instantiateTemplate } from "../../shared/templates";
import { LIMITS } from "../../shared/limits";
import { sourceAccess } from "../lib/access";
import {
  decryptTitle,
  encryptTitle,
  decryptItemFields,
  encryptItemFields,
  decorateSectionsForClient,
  decorateSourceConfigForClient,
  encryptSectionsForWrite,
  encryptPlannerConfigForWrite,
} from "../lib/sourceCrypto";
import { buildSourceCopy } from "../sources/copy";
import { deleteSourceItem, prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "../sources/items";
import {
  applyPlannerMutations,
  applyTimetableMutations,
  createSourceCommand,
  updateSourceCommand,
} from "../sources/commands";
import { createStudySeries, replanStudies, studySeriesSchema, studyReplanSchema } from "../sources/study";
import { z } from "zod";

export const sourceRoutes = new Hono<AppBindings>();
sourceRoutes.post(
  "/study/series",
  zValidator("json", studySeriesSchema.extend({ operation_id: z.string().uuid() })),
  async (c) => {
    const { operation_id, ...data } = c.req.valid("json");
    const result = await createStudySeries(c.env, c.var.userId, operation_id, data);
    return c.json(result, result.ok ? 200 : 422);
  },
);
sourceRoutes.post(
  "/study/replan",
  zValidator("json", studyReplanSchema.extend({ operation_id: z.string().uuid() })),
  async (c) => {
    const { operation_id, ...data } = c.req.valid("json");
    const result = await replanStudies(c.env, c.var.userId, operation_id, data);
    return c.json(result, result.ok ? 200 : 422);
  },
);

interface SourceRow {
  archived_at: string | null;
  id: string;
  user_id: string;
  type: string;
  title: string;
  icon: string | null;
  color: string | null;
  config_json: string;
  position: number;
  hidden: number;
  scenario_id: string | null;
  // 0023 (docs/ENCRYPTION.md): the title is Class C.
  title_enc: string | null;
  enc: number;
  // 0025: Tasks sections by ID, see "TASKS: sections by ID" in worker/lib/sourceCrypto.ts.
  sections_conv: number;
  sections_enc: number;
  sections_label_json: string | null;
  sections_label_enc: string | null;
  // 0041: Studies configuration text separated from structure.
  planner_conv: number;
  planner_enc: number;
  planner_text_json: string | null;
  planner_text_enc: string | null;
  config_version: number;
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
  created_by: string | null;
  // 0023: the title is Class C; payload_enc holds only the TEXT extracted from the payload
  // (note/focus/author/module/body), worker/lib/sourceCrypto.ts (splitItemPayload).
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
}

const safeParse = (s: string): Record<string, unknown> => {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/**
 * Types retired in the 2026-11 redesign: GET /sources does not list them. They remain in the database, in each
 * tool's sync pull and in the export. `?include_retired=1` returns the whole list: it is what the contract tests of
 * those tools use, and no app screen asks for it.
 */
const RETIRED_TYPES_JSON = JSON.stringify([...RETIRED_SOURCE_TYPES]);

sourceRoutes.get("/", async (c) => {
  const userId = c.var.userId;

  // my sources + those SHARED with me (source_members). shared_role marks both ends: 'owner' (mine, with guests)
  // and 'member' (another account's; for me it arrives without categories; the UI groups them as "Compartilhadas").
  // Items: mine + those of the sources others shared with me (these store the OWNER's user_id, so they come by
  // source_id).
  type SourceRowShared = SourceRow & { shared_role: "owner" | "member" | null };
  const [srcRes, itemRes, catRes, prefRes, ownerRes, assigneeRes] = await c.env.DB.batch<
    | SourceRowShared
    | ItemRow
    | { source_id: string; category_id: string }
    | { source_id: string; hide_today: number }
    | { id: string; display_name: string | null }
    | { item_id: string; user_id: string }
  >([
    c.env.DB.prepare(
      `SELECT s.*,
              CASE
                WHEN s.user_id != ?1 THEN 'member'
                WHEN EXISTS (SELECT 1 FROM source_members sm WHERE sm.source_id = s.id) THEN 'owner'
              END AS shared_role
       FROM sources s
       LEFT JOIN source_members m ON m.source_id = s.id AND m.user_id = ?1
       WHERE (s.user_id = ?1 OR m.user_id IS NOT NULL)
         AND s.type NOT IN (SELECT value FROM json_each(?2))
       ORDER BY s.position`,
    ).bind(userId, c.req.query("include_retired") === "1" ? "[]" : RETIRED_TYPES_JSON),
    c.env.DB.prepare(
      `SELECT i.* FROM source_items i
       WHERE i.user_id = ?1
          OR i.source_id IN (SELECT source_id FROM source_members WHERE user_id = ?1)
       ORDER BY i.position`,
    ).bind(userId),
    c.env.DB.prepare(
      `SELECT sc.source_id, sc.category_id FROM source_categories sc
       JOIN sources s ON s.id = sc.source_id WHERE s.user_id = ?1`,
    ).bind(userId),
    // PER-PERSON preferences (0013): only MINE, so a member's choice never leaks to the owner (§9)
    c.env.DB.prepare(`SELECT source_id, hide_today FROM user_source_prefs WHERE user_id = ?1`).bind(userId),
    // name of who shared with me (display_name, NEVER email, same pact as Notebook §6b); only owners of sources I
    // am a member of (no enumerating users)
    c.env.DB.prepare(
      `SELECT DISTINCT u.id, u.display_name FROM users u
       JOIN sources s ON s.user_id = u.id
       JOIN source_members m ON m.source_id = s.id
       WHERE m.user_id = ?1`,
    ).bind(userId),
    c.env.DB.prepare(
      `SELECT sia.item_id, sia.user_id FROM source_item_assignees sia
       JOIN sources s ON s.id = sia.source_id
       LEFT JOIN source_members sm ON sm.source_id = s.id AND sm.user_id = ?1
       WHERE s.user_id = ?1 OR sm.user_id IS NOT NULL`,
    ).bind(userId),
  ]);

  const items = itemRes.results as ItemRow[];
  const cats = catRes.results as { source_id: string; category_id: string }[];
  const assignees = new Map(
    (assigneeRes.results as { item_id: string; user_id: string }[]).map((row) => [row.item_id, row.user_id]),
  );

  // 0023: decrypts per row (DEK of the item OWNER, r.user_id, never of whoever asks, essential in the shared
  // branch, same pact as writing.ts/agenda.ts). getOrCreateDek caches per isolate, so repeating the call per item
  // costs no extra SELECT beyond the first per user.
  const decryptedItems = await Promise.all(
    items.map(async (it): Promise<SourceItem> => {
      const { title, payload } = await decryptItemFields(c.env.DB, c.env, it, safeParse(it.payload_json));
      return {
        id: it.id,
        source_id: it.source_id,
        user_id: it.user_id,
        kind: it.kind,
        title,
        payload,
        position: it.position,
        hidden: it.hidden === 1,
        created_by: it.created_by,
        assignee_id: assignees.get(it.id) ?? null,
      };
    }),
  );

  const itemsBySource = new Map<string, SourceItem[]>();
  for (const it of decryptedItems) {
    const list = itemsBySource.get(it.source_id) ?? [];
    list.push(it);
    itemsBySource.set(it.source_id, list);
  }

  const catsBySource = new Map<string, string[]>();
  for (const r of cats) {
    const list = catsBySource.get(r.source_id) ?? [];
    list.push(r.category_id);
    catsBySource.set(r.source_id, list);
  }

  const hideToday = new Map(
    (prefRes.results as { source_id: string; hide_today: number }[]).map((r) => [r.source_id, r.hide_today === 1]),
  );
  const ownerName = new Map(
    (ownerRes.results as { id: string; display_name: string | null }[]).map((r) => [r.id, r.display_name]),
  );

  const sources = await Promise.all(
    (srcRes.results as SourceRowShared[]).map(async (s): Promise<Source & { items: SourceItem[] }> => ({
      id: s.id,
      user_id: s.user_id,
      type: s.type as SourceType,
      title: await decryptTitle(c.env.DB, c.env, "sources", s),
      icon: s.icon,
      color: s.color,
      // 0025: sections[] reaches the client as {id,label} (decrypted label): no-op for non-`tasks` sources
      // (decorateSectionsForClient only acts if `config.sections` is an array).
      config: await decorateSourceConfigForClient(c.env.DB, c.env, "sources", s, safeParse(s.config_json)),
      position: s.position,
      hidden: s.hidden === 1,
      archived_at: s.archived_at,
      category_ids: catsBySource.get(s.id) ?? [],
      scenario_id: s.scenario_id ?? null,
      ...(s.shared_role ? { shared_role: s.shared_role } : {}),
      // who shared (only on another account's source): the UI shows "· name" on the card
      ...(s.shared_role === "member" ? { owner_name: ownerName.get(s.user_id) ?? null } : {}),
      // MY preference (0013): does this source mirror on Today? absence = yes
      ...(hideToday.get(s.id) ? { hide_today: true } : {}),
      items: itemsBySource.get(s.id) ?? [],
    })),
  );

  return c.json({ sources });
});

// POST /:id/copy: creates an INDEPENDENT source in the requester's account. Does not take completions, history,
// members or invites. A member can copy what they see; Area links of another account do not travel.
sourceRoutes.post("/:id/copy", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const built = await buildSourceCopy(c.env.DB, c.env, sourceId, userId);
  if (!built.ok) {
    if (built.status === 404) return c.json(built.body, 404);
    if (built.status === 409) return c.json(built.body, 409);
    return c.json(built.body, 422);
  }
  const copied = built.copy;
  await c.env.DB.batch(copied.statements);

  return c.json(
    {
      source: copied.source,
      copied: { events: copied.copiedEvents, exceptions: copied.copiedExceptions },
    },
    201,
  );
});

// PER-PERSON "shows on Today" toggle (0013). Owner OR member: the choice applies only to whoever chose (a member
// hiding it from their Today does not affect the owner's Today). Without access → not_found (§9: does not even
// confirm the source exists).
sourceRoutes.post("/:id/today", async (c) => {
  const userId = c.var.userId;
  const srcId = c.req.param("id");
  const body = await c.req.json<{ show?: unknown }>().catch(() => ({}) as { show?: unknown });
  if (typeof body.show !== "boolean") return c.json({ error: "invalid_body" }, 422);

  const access = await sourceAccess(c.env.DB, srcId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO user_source_prefs (user_id, source_id, hide_today, updated_at)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id, source_id) DO UPDATE SET hide_today = ?3, updated_at = ?4`,
  )
    .bind(userId, srcId, body.show ? 0 : 1, now)
    .run();

  return c.json({ source_id: srcId, hide_today: !body.show });
});

// Single-role singletons: Rhythm, Tasks and Picker cannot be duplicated in the same routine. The protection lives
// in the worker because retry, cache race, direct API and copy must not get past what the gallery already hides,
// and it now lives in worker/sources/commands.ts, along with the rest of what it means to create a source, so it
// also applies when the Assistant does the creating.

async function sourceResponse(env: Env, userId: string, id: string) {
  const existing = await env.DB.prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first<SourceRow>();
  if (!existing) return null;
  const [itemRows, catRows] = await env.DB.batch<ItemRow | { category_id: string }>([
    env.DB.prepare("SELECT * FROM source_items WHERE source_id = ?1 AND hidden = 0 ORDER BY position").bind(
      existing.id,
    ),
    env.DB.prepare("SELECT category_id FROM source_categories WHERE source_id = ?1").bind(existing.id),
  ]);
  const source: Source & { items: SourceItem[] } = {
    id: existing.id,
    user_id: existing.user_id,
    type: existing.type as SourceType,
    title: await decryptTitle(env.DB, env, "sources", existing),
    icon: existing.icon,
    color: existing.color,
    config: await decorateSourceConfigForClient(env.DB, env, "sources", existing, safeParse(existing.config_json)),
    position: existing.position,
    hidden: existing.hidden === 1,
    scenario_id: existing.scenario_id ?? null,
    category_ids: (catRows.results as { category_id: string }[]).map((r) => r.category_id),
    items: await Promise.all(
      (itemRows.results as ItemRow[]).map(async (it) => {
        const { title: itemTitle, payload } = await decryptItemFields(env.DB, env, it, safeParse(it.payload_json));
        return {
          id: it.id,
          source_id: it.source_id,
          user_id: it.user_id,
          kind: it.kind,
          title: itemTitle,
          payload,
          position: it.position,
          hidden: it.hidden === 1,
          created_by: it.created_by,
        };
      }),
    ),
  };
  return source;
}

// POST /: creates a new source (+ assigns it to categories via source_categories)
sourceRoutes.post("/", zValidator("json", createSourceSchema), async (c) => {
  const userId = c.var.userId;
  const { type, title, icon, color, config, category_ids, request_id } = c.req.valid("json");
  const id = request_id ? await requestIdentity(userId, "source", request_id) : undefined;

  // THE RULE FOR CREATING A SOURCE lives in worker/sources/commands.ts: singleton per routine, cap, scenario stamp,
  // position and the three encryptions. It left here when the Assistant started needing to create the right
  // structure in an empty account: two implementations of encryption and limit would be asking for one of them to
  // age without anyone noticing. What stayed in this route is the RESPONSE, which is its job.
  const created = await createSourceCommand(c.env, userId, {
    id,
    type,
    title,
    icon,
    color,
    config,
    categoryIds: category_ids,
  });
  if (!created.ok) return c.json({ error: "limit_reached", limit: "sources" }, 422);

  if (created.deduped) {
    const source = await sourceResponse(c.env, userId, created.sourceId);
    return c.json({ source, deduped: true });
  }

  const source: Source & { items: SourceItem[] } = {
    id: created.sourceId,
    user_id: userId,
    type,
    title,
    icon: icon ?? null,
    color: color ?? null,
    config: created.plannerEncrypted
      ? (config ?? {})
      : created.sectionsFields
        ? await decorateSectionsForClient(
            c.env.DB,
            c.env,
            "sources",
            { id: created.sourceId, user_id: userId, ...created.sectionsFields },
            created.sectionsConfig ?? {},
          )
        : (config ?? {}),
    position: created.position,
    hidden: false,
    scenario_id: created.scenarioId,
    category_ids,
    items: [],
  };
  return c.json({ source }, 201);
});

// Triggers of the 3 Rhythm moments ("after waking"/"after lunch"/"after dinner"): DATA seeded in the account's
// language AT CREATION, the same pact as RHYTHM_TITLE (src/features/areas/AreasPage.tsx), D17/CONTRACTS §8. Before,
// the template (shared/templates.ts) wrote hardcoded pt for every account (FR1); now the template has no text and
// this dictionary resolves it by `users.locale` at /from-template time: written as DATA, never retranslated.
const RHYTHM_TRIGGERS: Record<Locale, { manha: string; tarde: string; noite: string }> = {
  pt: { manha: "após acordar", tarde: "após almoço", noite: "após jantar" },
  en: { manha: "after waking up", tarde: "after lunch", noite: "after dinner" },
  es: { manha: "al despertar", tarde: "después de almorzar", noite: "después de cenar" },
  fr: { manha: "au réveil", tarde: "après le déjeuner", noite: "après le dîner" },
  it: { manha: "al risveglio", tarde: "dopo pranzo", noite: "dopo cena" },
  de: { manha: "nach dem Aufwachen", tarde: "nach dem Mittagessen", noite: "nach dem Abendessen" },
};

// POST /from-template: creates an ALREADY STRUCTURED source from a template (gallery). Templates are the single
// source of truth of the structure (shared/templates.ts).
sourceRoutes.post("/from-template", zValidator("json", fromTemplateSchema), async (c) => {
  const userId = c.var.userId;
  const { template_id, title, category_ids, request_id } = c.req.valid("json");
  const retryId = request_id ? await requestIdentity(userId, "template", request_id) : undefined;
  if (retryId) {
    const source = await sourceResponse(c.env, userId, retryId);
    if (source) return c.json({ source, deduped: true });
  }

  const template = getTemplate(template_id);
  if (!template) return c.json({ error: "unknown_template" }, 404);
  const inst = instantiateTemplate(template, title);

  const uRow = await c.env.DB.prepare("SELECT active_scenario_id, locale FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ active_scenario_id: string | null; locale: string | null }>();
  const activeScenario = uRow?.active_scenario_id ?? null;

  // FR1: the Rhythm (routine-week) gets the triggers of the 3 moments in the account's language, saved as config
  // (data), editable from then on like any user text.
  if (template.id === "routine-week") {
    const locale = (uRow?.locale as Locale | null) ?? "en";
    const tr = RHYTHM_TRIGGERS[locale] ?? RHYTHM_TRIGGERS.en;
    inst.config = {
      ...inst.config,
      moments: {
        manha: { trigger: tr.manha },
        tarde: { trigger: tr.tarde },
        noite: { trigger: tr.noite },
      },
    };
  }

  const tplCount = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((tplCount?.n ?? 0) >= LIMITS.sources) return c.json({ error: "limit_reached", limit: "sources" }, 422);

  const next = await c.env.DB.prepare("SELECT COALESCE(MAX(position) + 1, 0) AS pos FROM sources WHERE user_id = ?1")
    .bind(userId)
    .first<{ pos: number }>();
  const position = next?.pos ?? 0;

  const sourceId = retryId ?? crypto.randomUUID();
  const srcTitleEnc = await encryptTitle(c.env.DB, c.env, "sources", userId, sourceId, inst.title);
  // 0025: only matters for the dead template "tasks-board" (shared/templates.ts): the other templates have no
  // `sections`, encryptSectionsForWrite returns null and nothing changes. Defensive, not a real path today (Tasks
  // is born without config, see TasksPage).
  const plannerWrite =
    inst.type === "planner"
      ? await encryptPlannerConfigForWrite(c.env.DB, c.env, "sources", userId, sourceId, inst.config)
      : null;
  const configAfterPlanner = plannerWrite?.config ?? inst.config;
  const sectionsWrite = await encryptSectionsForWrite(c.env.DB, c.env, "sources", userId, sourceId, configAfterPlanner);
  const configForDb = sectionsWrite ? sectionsWrite.config : configAfterPlanner;
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO sources (id, user_id, type, title, icon, color, config_json, position, scenario_id, title_enc, enc,
                             sections_conv, sections_enc, sections_label_json, sections_label_enc,
                             planner_conv, planner_enc, planner_text_json, planner_text_enc)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`,
    ).bind(
      sourceId,
      userId,
      inst.type,
      srcTitleEnc.title,
      inst.icon,
      inst.color,
      JSON.stringify(configForDb),
      position,
      activeScenario,
      srcTitleEnc.titleEnc,
      srcTitleEnc.enc,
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

  for (let i = 0; i < category_ids.length; i++) {
    stmts.push(
      c.env.DB.prepare(
        // Only links an Area of the account itself: someone else's id is ignored.
        "INSERT OR IGNORE INTO source_categories (source_id, category_id, position) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM categories WHERE id = ?2 AND user_id = ?4)",
      ).bind(sourceId, category_ids[i], i, userId),
    );
  }

  const items: SourceItem[] = [];
  for (let i = 0; i < inst.items.length; i++) {
    const it = inst.items[i]!;
    const itemId = crypto.randomUUID();
    const itemEnc = await encryptItemFields(c.env.DB, c.env, userId, itemId, it.title, it.payload);
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position, title_enc, payload_enc, enc)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      ).bind(
        itemId,
        sourceId,
        userId,
        it.kind || null,
        itemEnc.title,
        itemEnc.payloadJson,
        i,
        itemEnc.titleEnc,
        itemEnc.payloadEnc,
        itemEnc.enc,
      ),
    );
    items.push({
      id: itemId,
      source_id: sourceId,
      user_id: userId,
      kind: it.kind || null,
      title: it.title,
      payload: it.payload,
      position: i,
      hidden: false,
    });
  }

  try {
    await c.env.DB.batch(stmts);
  } catch (error) {
    if (retryId) {
      const source = await sourceResponse(c.env, userId, retryId);
      if (source) return c.json({ source, deduped: true });
    }
    throw error;
  }

  const source: Source & { items: SourceItem[] } = {
    id: sourceId,
    user_id: userId,
    type: inst.type,
    title: inst.title,
    icon: inst.icon,
    color: inst.color,
    config:
      inst.type === "planner"
        ? inst.config
        : sectionsWrite
          ? await decorateSectionsForClient(
              c.env.DB,
              c.env,
              "sources",
              {
                id: sourceId,
                user_id: userId,
                sections_conv: sectionsWrite.sectionsConv,
                sections_enc: sectionsWrite.sectionsEnc,
                sections_label_json: sectionsWrite.sectionsLabelJson,
                sections_label_enc: sectionsWrite.sectionsLabelEnc,
              },
              sectionsWrite.config,
            )
          : inst.config,
    position,
    hidden: false,
    scenario_id: activeScenario,
    category_ids,
    items,
  };
  return c.json({ source }, 201);
});

// PATCH /:id: updates a source (narrow: only the fields sent)
sourceRoutes.patch("/:id", zValidator("json", updateSourceSchema), async (c) => {
  const userId = c.var.userId;
  const srcId = c.req.param("id");
  const body = c.req.valid("json");

  const result = await updateSourceCommand(c.env, userId, srcId, body);
  if (!result.ok) return c.json({ error: result.error }, result.error === "not_found" ? 404 : 422);

  // rereads to return the current state
  const row = await c.env.DB.prepare("SELECT * FROM sources WHERE id = ?1").bind(srcId).first<SourceRow>();
  const catRows = await c.env.DB.prepare("SELECT category_id FROM source_categories WHERE source_id = ?1")
    .bind(srcId)
    .all<{ category_id: string }>();
  const itemRows = await c.env.DB.prepare(
    "SELECT * FROM source_items WHERE source_id = ?1 AND hidden = 0 ORDER BY position",
  )
    .bind(srcId)
    .all<ItemRow>();

  // 0023: the response rebuilds the CURRENT state of the database, which with encryption on has an empty `title`
  // and the text in `title_enc`. Decrypting here (and in items) is what keeps the route contract the same as
  // before: whoever calls PATCH still gets readable text back, unaware of the encryption.
  const updated: Source & { items: SourceItem[] } = {
    id: row!.id,
    user_id: row!.user_id,
    type: row!.type as SourceType,
    title: await decryptTitle(c.env.DB, c.env, "sources", row!),
    icon: row!.icon,
    color: row!.color,
    config: await decorateSourceConfigForClient(c.env.DB, c.env, "sources", row!, safeParse(row!.config_json)),
    position: row!.position,
    hidden: row!.hidden === 1,
    scenario_id: row!.scenario_id ?? null,
    category_ids: catRows.results.map((r) => r.category_id),
    items: await Promise.all(
      itemRows.results.map(async (it) => {
        const { title, payload } = await decryptItemFields(c.env.DB, c.env, it, safeParse(it.payload_json));
        return {
          id: it.id,
          source_id: it.source_id,
          user_id: it.user_id,
          kind: it.kind,
          title,
          payload,
          position: it.position,
          hidden: it.hidden === 1,
        };
      }),
    ),
  };
  return c.json({ source: updated });
});

// PATCH /:id/planner-config: narrow intent, never a whole blob (CONTRACTS §10). Only the owner changes the
// structure. The UPDATE conditioned on the version closes the race between tabs: if another write won, the
// operation is reapplied over the new state instead of overwriting it.
sourceRoutes.patch("/:id/planner-config", zValidator("json", plannerConfigMutationSchema), async (c) => {
  const result = await applyPlannerMutations(c.env, c.var.userId, c.req.param("id"), [c.req.valid("json")]);
  if (!result.ok) {
    // Preserve the HTTP contract; the shared command calls an exhausted retry "conflict".
    const error = result.error === "conflict" ? "config_conflict" : result.error;
    return c.json(
      { error },
      error === "not_found" ? 404 : error === "config_conflict" || error === "duplicate_id" ? 409 : 422,
    );
  }
  return c.json({ config: result.config, config_version: result.configVersion });
});

// Generic grid of a source. Studies keeps the specialized route because subject and time slot may be born together;
// Routine and the Grid source use this single narrow contract.
sourceRoutes.patch("/:id/timetable-config", zValidator("json", timetableConfigMutationSchema), async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const mutation = c.req.valid("json");

  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  // The grid mutation has lived in worker/sources/commands.ts since the Assistant became able to register a whole
  // grid: there it accepts a LIST and resolves everything in one read and one write. From here a single mutation
  // still goes, and the response is the same as always.
  const result = await applyTimetableMutations(c.env, userId, sourceId, [mutation]);
  if (!result.ok)
    return c.json(
      { error: result.error },
      result.error === "not_found" ? 404 : result.error === "conflict" ? 409 : 422,
    );
  return c.json({ config: result.config, config_version: result.configVersion });
});

// DELETE /:id: deletes a source (cascades into source_items, source_categories, completion_log, source_members,
// share_invites). Only the OWNER deletes; a member never takes down the household's source.
sourceRoutes.delete("/:id", async (c) => {
  const userId = c.var.userId;
  const srcId = c.req.param("id");

  const access = await sourceAccess(c.env.DB, srcId, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  // 0020: CALM cascade of the Source link, the missing sibling of what categories.ts already did for the Area
  // (0017). `sources.config.section_source_links[sectionId] = sourceId` is pure JSON, no FK: the database releases
  // nothing on its own. Without this the Tasks section kept pointing to a DEAD source (the reported defect: "I
  // deleted the Studies source and the tasks did not go away"): what survived was not the task, it was the pointer.
  // The section STAYS, it only loses the label; deleting a source never destroys Tasks content. user_id scope on
  // every query (§9).
  const comVinculo = await c.env.DB.prepare(
    "SELECT id, config_json FROM sources WHERE user_id = ?1 AND type = 'tasks' AND id != ?2",
  )
    .bind(userId, srcId)
    .all<{ id: string; config_json: string }>();
  for (const row of comVinculo.results) {
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(row.config_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    const links = config.section_source_links;
    if (!links || typeof links !== "object") continue;
    const entries = Object.entries(links as Record<string, unknown>);
    const kept = entries.filter(([, v]) => v !== srcId);
    if (kept.length === entries.length) continue; // nothing pointed to this source
    config.section_source_links = Object.fromEntries(kept);
    await c.env.DB.prepare(
      "UPDATE sources SET config_json = ?1, updated_at = datetime('now') WHERE id = ?2 AND user_id = ?3",
    )
      .bind(JSON.stringify(config), row.id, userId)
      .run();
  }

  if (access.type === "calendar") {
    // `agenda_exceptions` and remote links predate the calendar's complete FKs. Cleaning explicitly avoids orphans
    // when the person deletes a whole calendar.
    await c.env.DB.batch([
      c.env.DB.prepare(
        `DELETE FROM agenda_exceptions WHERE user_id = ?1 AND series_id IN
         (SELECT id FROM agenda_events WHERE source_id = ?2 AND user_id = ?1)`,
      ).bind(userId, srcId),
      c.env.DB.prepare("DELETE FROM google_calendar_event_links WHERE user_id = ?1 AND source_id = ?2").bind(
        userId,
        srcId,
      ),
      // Link subscription (#75): the encrypted link leaves with the source.
      c.env.DB.prepare("DELETE FROM calendar_subscriptions WHERE user_id = ?1 AND source_id = ?2").bind(userId, srcId),
      // Subscription links (#75): the deleted calendar's stops responding, and it leaves the combined ones.
      c.env.DB.prepare(
        "UPDATE calendar_feeds SET revoked_at = datetime('now') WHERE user_id = ?1 AND source_id = ?2 AND revoked_at IS NULL",
      ).bind(userId, srcId),
      c.env.DB.prepare("DELETE FROM calendar_feed_sources WHERE source_id = ?1").bind(srcId),
      c.env.DB.prepare("DELETE FROM sources WHERE id = ?1 AND user_id = ?2").bind(srcId, userId),
    ]);
  } else {
    await c.env.DB.prepare("DELETE FROM sources WHERE id = ?1 AND user_id = ?2").bind(srcId, userId).run();
  }

  return c.json({ deleted: true });
});

// The hybrid's "+ adicionar": appends an item to the source. NARROW mutation (CONTRACTS §10) and scoped: owner OR
// member of the shared source (worker/lib/access.ts), otherwise it leaks (§9). The item stores the OWNER's user_id
// (the source is the home; per-owner limits/queries stay intact); created_by marks WHO created it (the member, if
// it was them).
sourceRoutes.post("/:id/items", zValidator("json", addItemSchema), async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const { request_id, ...body } = c.req.valid("json");
  const id = request_id ? await requestIdentity(userId, "item:" + sourceId, request_id) : undefined;
  if (!(await sourceAccess(c.env.DB, sourceId, userId))) return c.json({ error: "not_found" }, 404);
  const replay = async () => {
    if (!id) return null;
    const existing = await c.env.DB.prepare("SELECT * FROM source_items WHERE id=?1 AND source_id=?2 AND created_by=?3")
      .bind(id, sourceId, userId)
      .first<ItemRow>();
    if (!existing) return null;
    const plain = await decryptItemFields(c.env.DB, c.env, existing, safeParse(existing.payload_json));
    return {
      id: existing.id,
      source_id: sourceId,
      user_id: existing.user_id,
      kind: existing.kind,
      title: plain.title,
      payload: plain.payload,
      position: existing.position,
      hidden: !!existing.hidden,
      created_by: existing.created_by,
    };
  };
  const previous = await replay();
  if (previous) return c.json({ item: previous });
  const prepared = await prepareSourceItemCreateBatch(
    c.env,
    userId,
    sourceId,
    [body],
    undefined,
    id ? [id] : undefined,
  );
  if (!prepared.ok) {
    if (prepared.error === "not_found") return c.json({ error: prepared.error }, 404);
    if (prepared.error === "limit_reached") return c.json({ error: prepared.error, limit: "items" }, 422);
    return c.json({ error: prepared.error }, 422);
  }
  try {
    await c.env.DB.batch(prepared.statements);
  } catch (error) {
    const previous = await replay();
    if (previous) return c.json({ item: previous });
    throw error;
  }
  return c.json({ item: prepared.effects[0] }, 201);
});

// POST /:id/seed-workout: seeds the freshly created workout (guided setup) ATOMICALLY and IDEMPOTENTLY: all
// sessions + the final config (mode + "date" granularity) in a single transaction (DB.batch, same pattern as
// /from-template). The duplicate guard is config.setup === "pending":
//   • network dropped BEFORE commit → nothing changed; the retry reseeds cleanly (setup still pending, 0 items).
//   • network dropped AFTER commit (lost response) → the retry sees setup ALREADY removed → no-op, returns the
//     source as is (does not reseed). A concurrent double click serializes into the same final state.
// The initial DELETE clears any PARTIAL insert from an earlier attempt before reinserting the seed set, so
// repeating always converges to the SAME set, never double.
sourceRoutes.post("/:id/seed-workout", zValidator("json", seedWorkoutSchema), async (c) => {
  const userId = c.var.userId;
  const srcId = c.req.param("id");
  const { mode, modality, sessions } = c.req.valid("json");

  // Configuring the freshly created source belongs to the OWNER (a member does not seed someone else's workout).
  const access = await sourceAccess(c.env.DB, srcId, userId);
  if (!access || access.role !== "owner") return c.json({ error: "not_found" }, 404);

  const row = await c.env.DB.prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2")
    .bind(srcId, userId)
    .first<SourceRow>();
  if (!row || row.type !== "workout") return c.json({ error: "not_found" }, 404);

  const config = safeParse(row.config_json);
  if (config.setup === "pending") {
    const nextConfig: Record<string, unknown> = {
      ...config,
      mode,
      occurrence_granularity: "date",
      ...(modality ? { modality } : {}),
    };
    delete nextConfig.setup; // removes "pending": setup complete

    const stmts: D1PreparedStatement[] = [
      c.env.DB.prepare("DELETE FROM source_items WHERE source_id = ?1 AND user_id = ?2").bind(srcId, userId),
    ];
    // 0023: workout sessions are Class C (title and `focus` are the person's text): encrypt before they enter the
    // batch. `for` instead of `forEach` because encrypting is asynchronous and each statement can only be built
    // after the ciphertext is ready.
    for (const [i, sess] of sessions.entries()) {
      const payload: Record<string, unknown> = {};
      if (sess.focus) payload.focus = sess.focus;
      if (sess.dow && sess.dow.length) payload.dow = sess.dow;
      const itemId = crypto.randomUUID();
      const enc = await encryptItemFields(c.env.DB, c.env, userId, itemId, sess.title, payload);
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position, created_by, title_enc, payload_enc, enc)
           VALUES (?1, ?2, ?3, 'workout', ?4, ?5, ?6, ?3, ?7, ?8, ?9)`,
        ).bind(itemId, srcId, userId, enc.title, enc.payloadJson, i, enc.titleEnc, enc.payloadEnc, enc.enc),
      );
    }
    stmts.push(
      c.env.DB.prepare(
        "UPDATE sources SET config_json = ?1, updated_at = datetime('now') WHERE id = ?2 AND user_id = ?3",
      ).bind(JSON.stringify(nextConfig), srcId, userId),
    );

    await c.env.DB.batch(stmts); // transaction: either everything (items + config) or nothing
  }

  // returns the current state: seeded now, or already seeded by an earlier call (idempotent)
  const finalRow = await c.env.DB.prepare("SELECT * FROM sources WHERE id = ?1").bind(srcId).first<SourceRow>();
  const catRows = await c.env.DB.prepare("SELECT category_id FROM source_categories WHERE source_id = ?1")
    .bind(srcId)
    .all<{ category_id: string }>();
  const itemRows = await c.env.DB.prepare(
    "SELECT * FROM source_items WHERE source_id = ?1 AND hidden = 0 ORDER BY position",
  )
    .bind(srcId)
    .all<ItemRow>();

  // 0023: the sessions have just been written ENCRYPTED (title + `focus` in the payload): returning raw
  // finalRow/itemRows would show a blank title and a missing `focus` in the response of this same POST. Decrypts
  // like every other source return (GET /, PATCH /:id).
  const source: Source & { items: SourceItem[] } = {
    id: finalRow!.id,
    user_id: finalRow!.user_id,
    type: finalRow!.type as SourceType,
    title: await decryptTitle(c.env.DB, c.env, "sources", finalRow!),
    icon: finalRow!.icon,
    color: finalRow!.color,
    config: await decorateSectionsForClient(c.env.DB, c.env, "sources", finalRow!, safeParse(finalRow!.config_json)),
    position: finalRow!.position,
    hidden: finalRow!.hidden === 1,
    scenario_id: finalRow!.scenario_id ?? null,
    category_ids: catRows.results.map((r) => r.category_id),
    items: await Promise.all(
      itemRows.results.map(async (it) => {
        const { title, payload } = await decryptItemFields(c.env.DB, c.env, it, safeParse(it.payload_json));
        return {
          id: it.id,
          source_id: it.source_id,
          user_id: it.user_id,
          kind: it.kind,
          title,
          payload,
          position: it.position,
          hidden: it.hidden === 1,
        };
      }),
    ),
  };
  return c.json({ source });
});

// PATCH /:id/items/:itemId: updates an item (title, payload, position, hidden). Owner OR member (item CRUD belongs
// to the 'editor' role). Scoped by SOURCE (sourceAccess) and by the item's source_id: the item's user_id is the
// OWNER, so do NOT filter by the session user_id.
sourceRoutes.patch("/:id/items/:itemId", zValidator("json", updateItemSchema), async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const itemId = c.req.param("itemId");
  const body = c.req.valid("json");
  const prepared = await prepareSourceItemUpdate(c.env, userId, sourceId, itemId, body);
  if (!prepared.ok) {
    if (prepared.error === "not_found") return c.json({ error: prepared.error }, 404);
    return c.json({ error: prepared.error }, 422);
  }
  await c.env.DB.batch(prepared.statements);
  return c.json({ item: prepared.effects[0] });
});

// DELETE /:id/items/:itemId: deletes an item permanently. Owner OR member; scoped by SOURCE.
sourceRoutes.delete("/:id/items/:itemId", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.param("id");
  const itemId = c.req.param("itemId");

  const result = await deleteSourceItem(c.env.DB, userId, sourceId, itemId);
  if (!result.ok) return c.json({ error: result.error }, 404);

  return c.json({ deleted: true });
});

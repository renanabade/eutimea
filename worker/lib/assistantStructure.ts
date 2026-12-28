// worker/lib/assistantStructure.ts: CREATE THE RIGHT STRUCTURE WHEN IT DOES NOT EXIST.
//
// The case that led to this file: the person sent their college class times and the Assistant put everything in the
// Calendar, only for the following week, with no recurrence. It was not the model being dumb, it was the
// architecture. The Timetable had no write capability at all, the Calendar did, and the model picked the one it
// could execute. This is destination corruption by affordance, and the right answer is not to forbid the Calendar:
// it is to give the Timetable a door.
//
// MODEL DECISION, later corrected and recorded here because code does not shout its decisions.
//
// The previous version sent EVERY timetable to a standalone `timetable` source. That worked for a work shift roster
// and split a college in half: `planner` (Studies) already carries subjects, the academic term, an embedded weekly
// timetable (`config.classes`) AND dated items, and sending classes to a sibling `timetable` left exams and
// assignments with nowhere to go. The rule is now CONTEXTUAL, and both source types still exist because they
// represent different things:
//
//   academic context (subject, course, semester, exam) → Studies, with the timetable INSIDE
//   fixed schedule without academic context (roster, on-call) → standalone Timetable
//
// The two types remain SIBLINGS, with no FK between them: nothing here creates both together to satisfy a tree
// design that the database does not have.
//
// CREATION POLICY, in one line: create only as an UNAMBIGUOUS auxiliary effect of a write the person asked for, and
// only when no compatible source exists. An existing one is reused; several stop and ask, because picking the first
// would be picking at random.

import type { Env } from "../env";
import { LIMITS } from "../../shared/limits";
import { decryptTitle } from "./sourceCrypto";
import {
  applyPlannerMutations,
  applyTimetableMutations,
  prepareSourceCreate,
  type SourceVersionCondition,
} from "../sources/commands";
import type { PlannerConfigMutation, TimetableConfigMutation } from "../../shared/schemas";
import { mutateTimetableConfig } from "../../shared/timetableConfig";
import { mutatePlannerConfig } from "../../shared/plannerConfig";
import { prepareSourceItemCreateBatch, prepareSourceItemInserts } from "../sources/items";
import { assistantLanguageOf } from "./assistantLanguage";

/**
 * Canonical name of the Timetable in the six languages, `generated` class of the text policy: the product names it,
 * using the name the interface uses. Never "College 2026.2" or any other friendly invention about the person's
 * life.
 */
const TIMETABLE_TITLE: Record<ReturnType<typeof assistantLanguageOf>, string> = {
  pt: "Grade",
  en: "Timetable",
  es: "Horario",
  de: "Stundenplan",
  fr: "Emploi du temps",
  it: "Orario",
};

export type StructureResolution =
  | { ok: true; sourceId: string; created: boolean; creation?: D1PreparedStatement[] }
  | { ok: false; error: "ambiguous_source"; candidates: Array<{ id: string; title: string }> }
  | { ok: false; error: "limit_reached" | "not_found" };

/**
 * Resolves this account's Timetable, creating it when there is none.
 *
 * The three paths, explicit: none → create; one → reuse; several → return the names so the model can ask. What does
 * NOT exist is a fourth path where the first one in the list is picked.
 */
async function prepareTimetableSource(
  env: Env,
  userId: string,
  options: { sourceId?: string; locale?: string; config: Record<string, unknown> },
): Promise<StructureResolution> {
  const rows = await env.DB.prepare(
    "SELECT id, user_id, title, title_enc, enc FROM sources WHERE user_id = ?1 AND type = 'timetable' ORDER BY position",
  )
    .bind(userId)
    .all<{ id: string; user_id: string; title: string; title_enc: string | null; enc: number }>();

  if (options.sourceId) {
    const chosen = rows.results.find((row) => row.id === options.sourceId);
    return chosen ? { ok: true, sourceId: chosen.id, created: false } : { ok: false, error: "not_found" };
  }
  if (rows.results.length === 1) return { ok: true, sourceId: rows.results[0]!.id, created: false };
  if (rows.results.length > 1) {
    const candidates = await Promise.all(
      rows.results.map(async (row) => ({
        id: row.id,
        title: await decryptTitle(env.DB, env, "sources", row),
      })),
    );
    return { ok: false, error: "ambiguous_source", candidates };
  }

  const created = await prepareSourceCreate(env, userId, {
    type: "timetable",
    title: TIMETABLE_TITLE[assistantLanguageOf(options.locale)],
    config: options.config,
  });
  if (!created.ok) return { ok: false, error: "limit_reached" };
  return { ok: true, sourceId: created.sourceId, created: true, creation: created.statements };
}

export type TimetableSlotInput = {
  label: string;
  weekday: number;
  start: string;
  end?: string;
  detail?: string;
};

export type TimetableWriteResult =
  | { ok: true; sourceId: string; created: boolean; slots: number }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string }> };

/**
 * Registers fixed times in the Timetable: the whole structure at once, which is how the person sends it.
 *
 * RECURRENCE IS STRUCTURE, NOT COPIES: a timetable slot applies to every week of the semester by definition, which
 * is why it does not become N calendar events. Nothing here expands anything over time.
 *
 * Validation is the canonical one (`shared/timetableConfig.ts`, via `applyTimetableMutations`): an invalid range, a
 * day outside the cycle and the slot cap are rejected by the SAME function that rejects them on screen.
 */
export async function writeTimetableSlots(
  env: Env,
  userId: string,
  input: { source_id?: string; slots: TimetableSlotInput[] },
  locale?: string,
  receiptKey?: string,
): Promise<TimetableWriteResult> {
  const mutations: TimetableConfigMutation[] = input.slots.map((slot) => ({
    op: "add_slot",
    slot: {
      id: crypto.randomUUID(),
      weekday: slot.weekday,
      start: slot.start,
      end: slot.end ?? "",
      label: slot.label,
      detail: slot.detail ?? "",
    },
  }));
  // Validates the whole batch against an empty Timetable BEFORE creating the auxiliary source. Without this, an
  // impossible range returned "nothing was saved" while leaving an orphan Timetable in the account.
  let candidate: Record<string, unknown> = { timetable: [] };
  for (const mutation of mutations) {
    const checked = mutateTimetableConfig(candidate, mutation);
    if (!checked.ok) return { ok: false, error: checked.error };
    candidate = checked.config;
  }

  const resolved = await prepareTimetableSource(env, userId, { sourceId: input.source_id, locale, config: candidate });
  if (!resolved.ok) {
    return resolved.error === "ambiguous_source"
      ? { ok: false, error: resolved.error, candidates: resolved.candidates }
      : { ok: false, error: resolved.error };
  }
  if (resolved.creation) {
    await env.DB.batch([
      ...resolved.creation,
      ...structureReceipt(env, userId, resolved.sourceId, "upsert_timetable_slots", receiptKey),
      env.DB.prepare("UPDATE sources SET config_version=1 WHERE id=?1 AND user_id=?2").bind(resolved.sourceId, userId),
    ]);
  } else {
    const applied = await applyTimetableMutations(env, userId, resolved.sourceId, mutations, async (condition) => ({
      ok: true,
      statements: structureReceipt(env, userId, resolved.sourceId, "upsert_timetable_slots", receiptKey, condition),
    }));
    if (!applied.ok) return applied;
  }
  return { ok: true, sourceId: resolved.sourceId, created: resolved.created, slots: input.slots.length };
}

// --- STUDIES: THE ACADEMIC PACKAGE ---
//
// THE TIMETABLE BELONGS TO THE ACADEMIC EXPERIENCE, not the other way around. `planner` already has everything a
// semester needs: subjects (`config.disciplines`), an embedded weekly timetable (`config.classes`, via
// `add_class`/`add_discipline_class`) and dated items (`source_items` kind `study`, with `payload.date`,
// `payload.discipline` and `payload.exam`). A standalone `timetable` source covered only the class half: exams and
// assignments had nowhere to go, and the person ended up with two structures that do not know each other.
//
// NO NEW ACADEMIC FIELD was invented here. University, course and semester are the person's text and go into the
// abstractions that already exist: the source TITLE and `study_period_custom` (the term context of the Studies
// screen). Creating a university schema would be inventing product.

const STUDY_TITLE: Record<ReturnType<typeof assistantLanguageOf>, string> = {
  pt: "Estudos",
  en: "Study",
  es: "Estudios",
  de: "Lernen",
  fr: "Études",
  it: "Studio",
};

/**
 * Subject color: chosen by the PRODUCT, not by the model. It is `generated` class: asking the model for the color
 * would give it an interface decision and one more field to get wrong.
 */
const DISCIPLINE_PALETTE = ["#7C6BAF", "#4F8A6E", "#B4703C", "#3E6E9E", "#A8546B", "#6B7F3C", "#8A5FA8", "#3F7E80"];

export type StudyPlanInput = {
  source_id?: string;
  /** What the person calls this plan ("Geologia 2026.2"). Absent = the canonical interface name. */
  title?: string;
  /** Term context, as the person wrote it ("2026.2", "3º semestre"). */
  period?: string;
  disciplines: Array<{ code: string; name?: string }>;
  classes: Array<{ discipline: string; weekday: number; start: string; end?: string; room?: string }>;
  items: Array<{ title: string; date: string; discipline?: string; exam?: boolean }>;
};

export type StudyPlanResult =
  | { ok: true; sourceId: string; created: boolean; disciplines: number; classes: number; items: number }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string }> };

/**
 * Resolves this account's Studies through the same three paths as the Timetable: none → create; one → reuse;
 * several → return the names so the model can ask. Picking the first would be picking at random.
 */
async function prepareStudySource(
  env: Env,
  userId: string,
  options: { sourceId?: string; title?: string; locale?: string; config: Record<string, unknown> },
): Promise<StructureResolution> {
  const rows = await env.DB.prepare(
    "SELECT id, user_id, title, title_enc, enc FROM sources WHERE user_id = ?1 AND type = 'planner' ORDER BY position",
  )
    .bind(userId)
    .all<{ id: string; user_id: string; title: string; title_enc: string | null; enc: number }>();

  if (options.sourceId) {
    const chosen = rows.results.find((row) => row.id === options.sourceId);
    return chosen ? { ok: true, sourceId: chosen.id, created: false } : { ok: false, error: "not_found" };
  }
  if (rows.results.length === 1) return { ok: true, sourceId: rows.results[0]!.id, created: false };
  if (rows.results.length > 1) {
    const candidates = await Promise.all(
      rows.results.map(async (row) => ({
        id: row.id,
        title: await decryptTitle(env.DB, env, "sources", row),
      })),
    );
    return { ok: false, error: "ambiguous_source", candidates };
  }

  const created = await prepareSourceCreate(env, userId, {
    type: "planner",
    title: options.title?.trim() || STUDY_TITLE[assistantLanguageOf(options.locale)],
    config: options.config,
  });
  if (!created.ok) return { ok: false, error: "limit_reached" };
  return { ok: true, sourceId: created.sourceId, created: true, creation: created.statements };
}

/**
 * The subject KEY is derived from the CODE the person wrote, never from a random id: it is what links a class and a
 * dated item to the subject, and an opaque id would make the link impossible to re-verify. The LABEL remains their
 * text, untouched (provenance).
 */
function disciplineKey(code: string): string {
  const slug = code
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return slug || "d";
}

/**
 * Registers a WHOLE SEMESTER in a Studies source: subjects, weekly timetable and dated items.
 *
 * Everything goes through the canonical commands: `mutatePlannerConfig` (the same rule as the screen, via
 * `applyPlannerMutations`) and `prepareSourceItemCreateBatch` (the same path as `POST /sources/:id/items`, which
 * resolves access, limit, position and encryption, and resolves the DEK ONCE for the whole batch). No Planner SQL
 * is replicated here.
 *
 * VALIDATE BEFORE CREATING: the whole batch is first applied to an empty config in memory. Without this, an
 * impossible time range would leave an orphan Studies source in the account and answer "nothing was saved", the
 * defect the Timetable already had.
 */
export async function writeStudyPlan(
  env: Env,
  userId: string,
  input: StudyPlanInput,
  locale?: string,
  receiptKey?: string,
): Promise<StudyPlanResult> {
  if (input.items.length > LIMITS.itemsPerSource) return { ok: false, error: "limit_reached" };
  const keyOf = new Map<string, string>();
  const mutations: PlannerConfigMutation[] = [];
  const declareDiscipline = (code: string, name?: string) => {
    if (keyOf.has(code)) return;
    const key = disciplineKey(code);
    keyOf.set(code, key);
    mutations.push({
      op: "add_discipline",
      discipline: {
        key,
        // The LABEL is the person's text: the name when they gave one, otherwise the code itself. "GEO" stays
        // "GEO"; expanding it to "Geografia" was the defect that provenance closed.
        label: (name?.trim() || code.trim()).slice(0, 80),
        color: DISCIPLINE_PALETTE[keyOf.size % DISCIPLINE_PALETTE.length]!,
      },
    });
  };
  for (const discipline of input.disciplines) declareDiscipline(discipline.code, discipline.name);
  for (const [index, slot] of input.classes.entries()) {
    // A class of a subject that was not in the list: the subject is created along with it, with the code as label.
    // Rejecting would turn the person's omission into a half-done package.
    declareDiscipline(slot.discipline);
    mutations.push({
      op: "add_class",
      slot: {
        id: `a${index}-${crypto.randomUUID().slice(0, 8)}`,
        discipline: keyOf.get(slot.discipline)!,
        weekday: slot.weekday,
        start: slot.start,
        end: slot.end ?? "",
        room: (slot.room ?? "").slice(0, 80),
      },
    });
  }
  if (input.period?.trim()) {
    mutations.push({
      op: "set_study",
      study_unit: "discipline",
      study_unit_custom: "",
      study_period: "custom",
      study_period_custom: input.period.trim().slice(0, 80),
    });
  }

  let candidate: Record<string, unknown> = { disciplines: [], classes: [] };
  for (const mutation of mutations) {
    const checked = mutatePlannerConfig(candidate, mutation);
    if (!checked.ok) return { ok: false, error: checked.error };
    candidate = checked.config;
  }

  const resolved = await prepareStudySource(env, userId, {
    sourceId: input.source_id,
    title: input.title,
    locale,
    config: candidate,
  });
  if (!resolved.ok) {
    return resolved.error === "ambiguous_source"
      ? { ok: false, error: resolved.error, candidates: resolved.candidates }
      : { ok: false, error: resolved.error };
  }

  const items = input.items.map((item) => ({
    kind: "study",
    title: item.title,
    payload: {
      date: item.date,
      discipline: item.discipline ? (keyOf.get(item.discipline) ?? disciplineKey(item.discipline)) : "",
      exam: item.exam === true,
    },
  }));
  if (resolved.creation) {
    const prepared = await prepareSourceItemInserts(
      env,
      { actorId: userId, ownerId: userId, sourceId: resolved.sourceId, firstPosition: 0 },
      items,
    );
    await env.DB.batch([
      ...resolved.creation,
      ...prepared.statements,
      ...structureReceipt(env, userId, resolved.sourceId, "upsert_study_plan", receiptKey),
      ...(mutations.length
        ? [
            env.DB.prepare("UPDATE sources SET config_version=1 WHERE id=?1 AND user_id=?2").bind(
              resolved.sourceId,
              userId,
            ),
          ]
        : []),
    ]);
  } else {
    const applied = await applyPlannerMutations(env, userId, resolved.sourceId, mutations, async (condition) => {
      const prepared = items.length
        ? await prepareSourceItemCreateBatch(env, userId, resolved.sourceId, items, condition)
        : { ok: true as const, statements: [] };
      if (!prepared.ok) return prepared;
      return {
        ok: true,
        statements: [
          ...prepared.statements,
          ...structureReceipt(env, userId, resolved.sourceId, "upsert_study_plan", receiptKey, condition),
        ],
      };
    });
    if (!applied.ok) return applied;
  }

  return {
    ok: true,
    sourceId: resolved.sourceId,
    created: resolved.created,
    disciplines: keyOf.size,
    classes: input.classes.length,
    items: items.length,
  };
}

function structureReceipt(
  env: Env,
  userId: string,
  sourceId: string,
  tool: "upsert_study_plan" | "upsert_timetable_slots",
  key?: string,
  condition?: SourceVersionCondition,
): D1PreparedStatement[] {
  if (!key) return [];
  return [
    env.DB.prepare(
      `INSERT INTO assistant_mutations (user_id,idempotency_key,tool_name,resource_id)
     SELECT ?1,?2,?3,?4${condition ? ` WHERE ${condition.sql}` : ""}`,
    ).bind(userId, key, tool, sourceId, ...(condition?.values ?? [])),
  ];
}

import { z } from "zod";
import { updateMeSchema } from "../../shared/schemas";
import { readAccountPreferences, updateAccountPreferences } from "../account/preferences";
import type { Env } from "../env";
import type { AssistantCapability } from "../../shared/assistant";
import {
  assistantToolDefinitions,
  assistantCapabilitySchemas,
  assistantCapabilityMetadata,
} from "../lib/assistantCapabilities";
import { dispatchCapability } from "../lib/assistant";
import { createSourceSchema } from "../../shared/schemas";
import { prepareSourceCreate } from "../sources/commands";
import { projectSchema, readProjects, writeProject } from "./projects";
import {
  createStudySchedule,
  createStudySeries,
  replanStudies,
  studyScheduleSchema,
  studySeriesSchema,
  studyReplanSchema,
} from "../sources/study";
import { organizationSyncOperationSchema, organizationSyncPullSchema } from "../../shared/organization/sync";
import { applyOrganizationOperation, pullOrganization } from "../organization/sync";
import { academicSyncOperationSchema, academicSyncPullSchema } from "../../shared/academic/sync";
import { applyAcademicOperation, pullAcademic } from "../academic/sync";
import { writingSyncOperationSchema, writingSyncPullSchema } from "../../shared/writing/sync";
import { applyWritingOperation, pullWriting } from "../writing/sync";
import { agendaSyncOperationSchema, agendaSyncPullSchema } from "../../shared/agenda/sync";
import { applyAgendaOperation, pullAgenda } from "../agenda/sync";
import { cycleSyncOperationSchema, cycleSyncPullSchema } from "../../shared/cycle/sync";
import { applyCycleOperation, pullCycle } from "../cycle/sync";
import { libraryOperationSchema, libraryReadSchema } from "../../shared/reading/library";
import { applyLibraryOperation, readReadingLibraryDocuments } from "../reading/library";
import { rhythmSyncOperationSchema, rhythmSyncPullSchema } from "../../shared/rhythm/sync";
import { applyRhythmOperation, pullRhythm } from "../rhythm/sync";
import { taskSyncOperationSchema, taskSyncPullSchema } from "../../shared/tasks/sync";
import { applyTaskOperation, pullTasks } from "../tasks/sync";
import { listSyncOperationSchema, listSyncPullSchema } from "../../shared/list/sync";
import { applyListOperation, pullLists } from "../list/sync";
import { shoppingSyncOperationSchema, shoppingSyncPullSchema } from "../../shared/shopping/sync";
import { applyShoppingOperation, pullShopping } from "../shopping/sync";
import { workoutSyncOperationSchema, workoutSyncPullSchema } from "../../shared/workout/sync";
import { applyWorkoutOperation, pullWorkout } from "../workout/sync";
import { noteSyncOperationSchema, noteSyncPullSchema } from "../../shared/note/sync";
import { applyNoteOperation, pullNote } from "../note/sync";
import { sourceAccess } from "../lib/access";
import { calculateWeeklyBlocks, weeklyBlocksSchema } from "./weeklyBlocks";

/** What the model may send: the input side, so defaulted fields stay optional. */
const toolParameters = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: "draft-7", io: "input", unrepresentable: "any" });

type Context = { env: Env; userId: string; effectId: string; timezone: string };
type Entry = AssistantCapability & { execute: (args: unknown, ctx: Context) => Promise<unknown> };
const entries = new Map<string, Entry>();
function registerDomain<O extends z.ZodTypeAny, P extends z.ZodTypeAny>(
  domain: string,
  operations: O,
  pullSchema: P,
  apply: (env: Env, user: string, op: z.output<O>) => Promise<unknown>,
  pull: (env: Env, user: string, query: z.output<P>) => Promise<unknown>,
  /** Table holding each item's current version, so changes the person asked for do not depend on
   *  the model paging the whole read for versions. */
  versionTable?: string,
) {
  const readName = domain + "_read";
  entries.set(readName, {
    name: readName,
    description:
      "Read current " +
      domain +
      " documents and versions. While has_more is true, call again passing back after, until and snapshot exactly as returned (large sources continue through snapshot while after stays the same). State overrides memory.",
    parameters: toolParameters(pullSchema),
    risk: "read",
    source_types: [domain],
    execute: (raw, c) => pull(c.env, c.userId, pullSchema.parse(raw)),
  });
  // Each actual shared operation gets its own discoverable contract. No second SQL adapter.
  const options = (operations as unknown as { options: z.ZodObject[] }).options;
  for (const option of options) {
    const operation = option.shape.type.value as string;
    const name = domain + "_" + operation.replaceAll(".", "_");
    const schema = option.omit({ operation_id: true });
    if (versionTable && (operation === "item.delete" || operation === "item.update")) {
      const remove = operation === "item.delete";
      const input = schema.partial({ base_version: true });
      entries.set(name, {
        name,
        description:
          domain +
          ": " +
          operation +
          (remove
            ? ". Permanently removes one item. Several removals go in one batch with summary."
            : ". Changes only the supplied fields of one item.") +
          " base_version is optional; without it the server uses the current one.",
        parameters: toolParameters(input),
        risk: remove ? "destructive_write" : "common_write",
        source_types: [domain],
        async execute(raw, c) {
          const data = input.parse(raw) as { id: string; source_id: string; base_version?: number };
          const base_version =
            data.base_version ??
            (await c.env.DB.prepare(
              `SELECT version FROM ${versionTable} WHERE resource='item' AND id=?1 AND source_id=?2 AND deleted=0`,
            )
              .bind(data.id, data.source_id)
              .first<{ version: number }>()
              .then((row) => row?.version ?? null));
          if (base_version === null)
            return {
              ok: false,
              error: "not_found",
              recovery: "This item no longer exists; do not try to change it again.",
            };
          return apply(c.env, c.userId, operations.parse({ ...data, base_version, operation_id: c.effectId }));
        },
      });
      continue;
    }
    const productMeaning =
      domain === "organization" && operation === "category.create"
        ? " Creates an Area, the product folder/group used to link all resources of an ongoing project."
        : domain === "organization" && operation === "category.update"
          ? " Updates an existing Area."
          : domain === "writing"
            ? " Caderno/Notebook page or folder; independent of sources and Areas. Use this for free writing the person wants to keep and reread."
            : domain === "note"
              ? " Short Note resource in Areas, not a Caderno/Notebook page. Report this exact destination."
              : "";
    entries.set(name, {
      name,
      description:
        domain +
        ": " +
        operation +
        "." +
        productMeaning +
        " Read versions before updates. New resources require a new UUID. Preserve supplied names; generated content is allowed for an authorized objective.",
      parameters: toolParameters(schema),
      risk: operation.includes("delete") ? "destructive_write" : "common_write",
      source_types: [domain],
      execute: (raw, c) => apply(c.env, c.userId, operations.parse({ ...schema.parse(raw), operation_id: c.effectId })),
    });
  }
}
registerDomain(
  "organization",
  organizationSyncOperationSchema,
  organizationSyncPullSchema,
  applyOrganizationOperation,
  pullOrganization,
);
registerDomain(
  "academic",
  academicSyncOperationSchema,
  academicSyncPullSchema,
  applyAcademicOperation,
  pullAcademic,
  "academic_sync_versions",
);
registerDomain("writing", writingSyncOperationSchema, writingSyncPullSchema, applyWritingOperation, pullWriting);
registerDomain("agenda", agendaSyncOperationSchema, agendaSyncPullSchema, applyAgendaOperation, pullAgenda);
registerDomain(
  "cycle",
  cycleSyncOperationSchema,
  cycleSyncPullSchema,
  applyCycleOperation,
  pullCycle,
  "cycle_sync_versions",
);
registerDomain(
  "reading",
  libraryOperationSchema,
  libraryReadSchema,
  async (env, user, op) => ({
    ...(await applyLibraryOperation(env, user, op)),
    id: op.id,
    resource: op.type.split(".")[0],
  }),
  readReadingLibraryDocuments,
);
registerDomain(
  "rhythm",
  rhythmSyncOperationSchema,
  rhythmSyncPullSchema,
  applyRhythmOperation,
  pullRhythm,
  "rhythm_sync_versions",
);
registerDomain(
  "tasks",
  taskSyncOperationSchema,
  taskSyncPullSchema,
  applyTaskOperation,
  pullTasks,
  "task_sync_versions",
);
registerDomain(
  "list",
  listSyncOperationSchema,
  listSyncPullSchema,
  applyListOperation,
  pullLists,
  "list_sync_versions",
);
registerDomain(
  "shopping",
  shoppingSyncOperationSchema,
  shoppingSyncPullSchema,
  applyShoppingOperation,
  pullShopping,
  "shopping_sync_versions",
);
registerDomain(
  "workout",
  workoutSyncOperationSchema,
  workoutSyncPullSchema,
  applyWorkoutOperation,
  pullWorkout,
  "workout_sync_versions",
);
registerDomain("note", noteSyncOperationSchema, noteSyncPullSchema, applyNoteOperation, pullNote, "note_sync_versions");

// Existing operations retain their validators and account access checks, without concept ceilings.
for (const definition of assistantToolDefinitions) {
  const name = definition.function.name as keyof typeof assistantCapabilitySchemas;
  if (name === "background_web_context" || name === "create_reading_list" || name === "add_reading_items") continue;
  const metadata = assistantCapabilityMetadata[name];
  entries.set(name, {
    name,
    description:
      definition.function.description +
      (["upsert_study_plan", "upsert_timetable_slots"].includes(name)
        ? " Neste núcleo source_id é obrigatório: use o recurso escolhido ou create_source antes, se realmente precisar de um novo. Uma Grade pode ser independente, sem Área."
        : ""),
    parameters: definition.function.parameters,
    risk: metadata.risk,
    source_types: metadata.sourceTypes,
    execute: (raw, c) => {
      const data = assistantCapabilitySchemas[name].parse(raw);
      if (
        (name === "upsert_study_plan" || name === "upsert_timetable_slots") &&
        !("source_id" in data && data.source_id)
      ) {
        return Promise.resolve({
          ok: false,
          error: "explicit_source_required",
          recovery:
            "Supply the source_id of the existing resource the user chose. Only use create_source when no existing destination was chosen and a new resource is needed.",
        });
      }
      return dispatchCapability(name, data, {
        env: c.env,
        userId: c.userId,
        idempotencyKey: c.effectId,
        viewerTimeZone: c.timezone,
      });
    },
  });
}
entries.set("create_source", {
  name: "create_source",
  description:
    "Create a NEW source and link it to Areas through category_ids. A source is never an Area; create Areas with organization_category_create. Respect an explicitly chosen existing source even for a new phase; create a source only when no existing destination was chosen and a new resource is needed. Do not add Area links when the user declined them. Tasks and Rhythm follow the product's singleton rule.",
  parameters: toolParameters(createSourceSchema),
  risk: "common_write",
  source_types: [],
  async execute(raw, c) {
    const data = createSourceSchema.parse(raw);
    if (data.type === "reading_list")
      return {
        ok: false,
        error: "reading_is_a_tool",
        recovery:
          "Use reading_book_create for books or reading_shelf_create for an optional shelf. Leitura has a fixed name and never needs a source.",
      };
    for (const id of data.category_ids) {
      if (!(await c.env.DB.prepare("SELECT id FROM categories WHERE id=?1 AND user_id=?2").bind(id, c.userId).first()))
        return { ok: false, error: "invalid_category" };
    }
    const existing = await c.env.DB.prepare(
      "SELECT source_id FROM assistant_source_receipts WHERE user_id=?1 AND effect_id=?2",
    )
      .bind(c.userId, c.effectId)
      .first<{ source_id: string }>();
    if (existing) return { ok: true, data: existing };
    const prepared = await prepareSourceCreate(c.env, c.userId, { ...data, categoryIds: data.category_ids });
    if (!prepared.ok) return prepared;
    await c.env.DB.batch([
      ...prepared.statements,
      c.env.DB.prepare("INSERT INTO assistant_source_receipts(user_id,effect_id,source_id) VALUES(?1,?2,?3)").bind(
        c.userId,
        c.effectId,
        prepared.sourceId,
      ),
    ]);
    return { ok: true, data: { source_id: prepared.sourceId, deduped: prepared.deduped } };
  },
});
entries.set("upsert_weekly_blocks", {
  name: "upsert_weekly_blocks",
  description:
    "Add weekly blocks to an existing Grade or Studies source from each day's starting time, ordered subjects/durations, and breaks. PREFER this over hand-calculating start/end times. The server calculates all times, rejects crossing midnight, preserves existing content and saves the batch atomically. Does not replace existing slots or set an end date. Read existing contents to avoid duplicating a saved schedule.",
  parameters: toolParameters(weeklyBlocksSchema),
  risk: "common_write",
  source_types: ["planner", "timetable"],
  async execute(raw, c) {
    const input = weeklyBlocksSchema.parse(raw);
    const access = await sourceAccess(c.env.DB, input.source_id, c.userId);
    if (!access) return { ok: false, error: "source_not_found" };
    if (access.type !== "planner" && access.type !== "timetable") return { ok: false, error: "invalid_source_type" };
    const calculated = calculateWeeklyBlocks(input);
    if (!calculated.ok) return calculated;
    const context = { env: c.env, userId: c.userId, idempotencyKey: c.effectId, viewerTimeZone: c.timezone };
    if (access.type === "planner") {
      return dispatchCapability(
        "upsert_study_plan",
        assistantCapabilitySchemas.upsert_study_plan.parse({
          source_id: input.source_id,
          classes: calculated.slots.map(({ name, ...slot }) => ({ ...slot, discipline: name })),
        }),
        context,
      );
    }
    return dispatchCapability(
      "upsert_timetable_slots",
      assistantCapabilitySchemas.upsert_timetable_slots.parse({
        source_id: input.source_id,
        slots: calculated.slots.map(({ name, ...slot }) => ({ ...slot, label: name })),
      }),
      context,
    );
  },
});
export function catalog(): AssistantCapability[] {
  return [...entries.values()].map(({ execute: _, ...entry }) => entry);
}
export function capability(name: string) {
  return entries.get(name);
}
/**
 * Studies items point at a discipline by its key. A plan that names "Cálculo II" must find that discipline in the
 * Studies source, or create it there, or the Discipline section stays empty (A17).
 */
const disciplineSlug = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64) || "d";
const plainText = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
async function disciplineKeys(c: Context, sourceId: unknown, names: unknown[]): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  const wanted = [...new Set(names.filter((name): name is string => typeof name === "string" && !!name.trim()))];
  if (typeof sourceId !== "string" || !wanted.length) return keys;
  const context = {
    env: c.env,
    userId: c.userId,
    idempotencyKey: c.effectId + ":disciplines",
    viewerTimeZone: c.timezone,
  };
  const plan = (await dispatchCapability("get_study_plan", { source_id: sourceId }, context)) as {
    ok: boolean;
    data?: { disciplines?: { key?: unknown; label?: unknown }[] };
  };
  if (!plan.ok) return keys; // The write itself reports the missing or foreign source.
  const existing = plan.data?.disciplines ?? [];
  const missing: string[] = [];
  for (const name of wanted) {
    const found = existing.find(
      (discipline) =>
        discipline.key === name ||
        discipline.key === disciplineSlug(name) ||
        (typeof discipline.label === "string" && plainText(discipline.label) === plainText(name)),
    );
    if (typeof found?.key === "string") keys.set(name, found.key);
    else missing.push(name);
  }
  if (missing.length) {
    const added = (await dispatchCapability(
      "upsert_study_plan",
      { source_id: sourceId, disciplines: missing.slice(0, 40).map((name) => ({ code: name.trim().slice(0, 64) })) },
      context,
    )) as { ok: boolean };
    if (added.ok) for (const name of missing) keys.set(name, disciplineSlug(name.trim().slice(0, 64)));
  }
  return keys;
}
entries.set("study_series", {
  name: "study_series",
  description:
    "Create dated study activities in an explicit existing source, with a start/end period, duration and configurable review intervals. Split large periods. Does not create or reuse a source implicitly. A discipline the source does not have yet is created in it.",
  parameters: toolParameters(studySeriesSchema),
  risk: "common_write",
  source_types: ["planner"],
  async execute(raw, c) {
    const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const keys = await disciplineKeys(c, input.source_id, [input.discipline]);
    const key = typeof input.discipline === "string" ? keys.get(input.discipline) : undefined;
    return createStudySeries(c.env, c.userId, c.effectId, key ? { ...input, discipline: key } : raw);
  },
});
entries.set("study_schedule", {
  name: "study_schedule",
  description:
    "Create a batch of explicit dated activities in an existing Studies source. Preserve each supplied date, discipline, duration and note exactly, including exceptions and rest days. It never invents Agenda times and never creates or reuses a source implicitly. A discipline the source does not have yet is created in it.",
  parameters: toolParameters(studyScheduleSchema),
  risk: "common_write",
  source_types: ["planner"],
  async execute(raw, c) {
    const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const items = Array.isArray(input.items) ? (input.items as Record<string, unknown>[]) : [];
    const keys = await disciplineKeys(
      c,
      input.source_id,
      items.map((item) => item?.discipline),
    );
    if (!keys.size) return createStudySchedule(c.env, c.userId, c.effectId, raw);
    return createStudySchedule(c.env, c.userId, c.effectId, {
      ...input,
      items: items.map((item) =>
        typeof item?.discipline === "string" && keys.has(item.discipline)
          ? { ...item, discipline: keys.get(item.discipline) }
          : item,
      ),
    });
  },
});
entries.set("study_replan", {
  name: "study_replan",
  description:
    "Move future unfinished study occurrences without recreating completed work. Read versions and dates first; verify actual changes afterward.",
  parameters: toolParameters(studyReplanSchema),
  risk: "common_write",
  source_types: ["planner"],
  execute: (raw, c) => replanStudies(c.env, c.userId, c.effectId, raw),
});
entries.set("project_read", {
  name: "project_read",
  description: "Read persistent project goals, constraints and decisions. Current resources override older memories.",
  parameters: toolParameters(z.object({ area_id: z.string().uuid().optional() })),
  risk: "read",
  source_types: ["areas"],
  execute: (raw, c) =>
    readProjects(c.env, c.userId, z.object({ area_id: z.string().uuid().optional() }).parse(raw).area_id),
});
entries.set("project_update", {
  name: "project_update",
  description:
    "Save user-visible project memory linked to an Area. Read revision first; use revision zero only to create.",
  parameters: toolParameters(projectSchema),
  risk: "common_write",
  source_types: ["areas"],
  async execute(raw, c) {
    const result = (await writeProject(c.env, c.userId, raw)) as {
      ok?: boolean;
      error?: string;
      [key: string]: unknown;
    };
    return result.error === "not_found"
      ? {
          ...result,
          recovery:
            "area_id must identify an existing Area. Create it with organization_category_create, then link sources through category_ids before saving project memory.",
        }
      : result;
  },
});
entries.set("account_preferences_read", {
  name: "account_preferences_read",
  description:
    "Read the account's current visual, language and routine preferences. No email, credentials, billing or device secrets.",
  parameters: toolParameters(z.object({}).strict()),
  risk: "read",
  source_types: ["preferences"],
  execute: (_raw, c) => readAccountPreferences(c.env, c.userId),
});
const assistantPreferenceSchema = updateMeSchema
  .omit({ product_metrics_enabled: true })
  .refine((body) => Object.keys(body).length > 0);
entries.set("account_preferences_update", {
  name: "account_preferences_update",
  description:
    "Update ordinary account preferences through the same rules as Settings, including paid theme eligibility. Ask before changing preferences unrelated to the user's goal. Product telemetry deletion remains in Settings.",
  parameters: toolParameters(updateMeSchema.omit({ product_metrics_enabled: true })),
  risk: "common_write",
  source_types: ["preferences"],
  execute: (raw, c) => updateAccountPreferences(c.env, c.userId, assistantPreferenceSchema.parse(raw)),
});

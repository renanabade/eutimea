// shared/schemas.ts: Zod for EVERY API body (ARCHITECTURE §3).
// Mutations are NARROW (CONTRACTS §10): no "save the whole state".

import { z } from "zod";
import { isoDateStr } from "./dateSchema";
import { patchSchema } from "./patchSchema";
import { currencySchema } from "./currency";
import { SUGGESTION_MAX_LENGTH, SHOPPING_MAX_PRICE, SHOPPING_MAX_QTY, LIMITS } from "./limits";
import { DATE_FORMATS, HOUR_CYCLES, isValidTimeZone, normalizeRegion } from "./region";
import { AVATAR_IDS } from "./avatars";
import { isEmptyRange } from "./eventTime";
import { STUDY_PERIOD_MODES, STUDY_UNIT_MODES } from "./study";

export const sourceTypeSchema = z.enum([
  "list",
  "tasks",
  "rhythm",
  "cycle",
  "planner",
  "timetable",
  "reading_list",
  "calendar",
  "picker",
  "note",
  "workout",
  "shopping",
]);

// --- shopping list (item payload) ---
// List item: `title` is the product name (user DATA, CONTRACTS §8). The payload stores price and quantity, which
// are also DATA, never i18n. Rules: price ≥ 0 (cents accepted) and WHOLE quantity ≥ 1. Ceilings in shared/limits.ts
// stop overflow/abuse of the field. The worker validates this when the source is `shopping`.
export const shoppingItemPayloadSchema = z.object({
  preco: z.number().min(0).max(SHOPPING_MAX_PRICE),
  qtde: z.number().int().min(1).max(SHOPPING_MAX_QTY),
});
export type ShoppingItemPayload = z.infer<typeof shoppingItemPayloadSchema>;

export const occurrenceGranularitySchema = z.enum(["date", "week", "identity"]);

// --- completion (the heart) ---
// Checking from Today, calendar or the source page writes the SAME source_key.
export const toggleCompletionSchema = z.object({
  source_key: z.string().min(1).max(512),
  done: z.boolean(),
});
export type ToggleCompletion = z.infer<typeof toggleCompletionSchema>;

// --- second flag, orthogonal (reading_list highlight etc.) ---
export const setFlagSchema = z.object({
  source_key: z.string().min(1).max(512),
  flag: z.string().min(1).max(64),
  value: z.string().max(256).nullable().optional(),
});
export type SetFlag = z.infer<typeof setFlagSchema>;

// --- categories / folders ---
export const createCategorySchema = z.object({
  name: z.string().min(1).max(120),
  parent_id: z.string().nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
});
export type CreateCategory = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = patchSchema(createCategorySchema).extend({
  position: z.number().int().optional(),
  hidden: z.boolean().optional(),
});
export type UpdateCategory = z.infer<typeof updateCategorySchema>;

// Size ceiling for free JSON fields (config/payload): stops an authenticated account from inflating D1 with giant
// blobs per row (up to 200 sources × 500 items). 16 KB serialized is ample for any real config (rhythm moment,
// freq, workout entries…) and blocks storage abuse.
const boundedJson = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= 16_384, { message: "payload_too_large" });

// --- fontes --------------------------------------------------------------------------
export const createSourceSchema = z.object({
  request_id: z.string().uuid().optional(),
  type: sourceTypeSchema,
  title: z.string().min(1).max(160),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  config: boundedJson.optional(),
  category_ids: z.array(z.string().max(64)).max(LIMITS.categories).default([]),
});
export type CreateSource = z.infer<typeof createSourceSchema>;

export const updateSourceSchema = patchSchema(createSourceSchema).extend({
  archived: z.boolean().optional(),
  position: z.number().int().optional(),
  hidden: z.boolean().optional(),
  // move the source between ROUTINES (profiles): null = Routine 1 (base); string = one of the user's routines.
  scenario_id: z.string().min(1).max(64).nullable().optional(),
});
export type UpdateSource = z.infer<typeof updateSourceSchema>;

const plannerDisciplineSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  color: z.string().min(1).max(32),
  // Term (semester) the subject belongs to; absent = applies to all.
  period: z.string().min(1).max(64).optional(),
  // Notebook folder of this subject (note_pages.id). Only a pointer: if the folder is gone, the next tap makes one.
  notebook: z.string().min(1).max(64).optional(),
});
const plannerDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const plannerPeriodSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  start: plannerDaySchema,
  end: plannerDaySchema,
});
const plannerClockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const plannerClassSchema = z.object({
  id: z.string().min(1).max(64),
  discipline: z.string().min(1).max(64),
  weekday: z.number().int().min(0).max(6),
  start: plannerClockSchema,
  end: z.union([plannerClockSchema, z.literal("")]),
  room: z.string().max(80),
});

/**
 * Narrow operations on the Studies config. The client never sends back the whole blob; the Worker applies the
 * intent over the newest version and protects the write with config_version.
 */
export const plannerConfigMutationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("set_study"),
    study_unit: z.enum(STUDY_UNIT_MODES),
    study_unit_custom: z.string().max(80),
    study_period: z.enum(STUDY_PERIOD_MODES),
    study_period_custom: z.string().max(80),
  }),
  z.object({ op: z.literal("add_discipline"), discipline: plannerDisciplineSchema }),
  z.object({
    op: z.literal("update_discipline"),
    key: z.string().min(1).max(64),
    label: z.string().min(1).max(80).optional(),
    color: z.string().min(1).max(32).optional(),
    period: z.string().min(1).max(64).nullable().optional(),
    notebook: z.string().min(1).max(64).nullable().optional(),
  }),
  // Pause of the whole Studies source (shared/routinePause.ts); null resumes.
  z.object({
    op: z.literal("set_pause"),
    pause: z.object({ from: plannerDaySchema, until: plannerDaySchema.nullable() }).nullable(),
  }),
  z.object({ op: z.literal("delete_discipline"), key: z.string().min(1).max(64) }),
  // adopt_unassigned: subjects still without a term join this one (the first term of someone who already had
  // Studies).
  z.object({ op: z.literal("add_period"), period: plannerPeriodSchema, adopt_unassigned: z.boolean().optional() }),
  z.object({
    op: z.literal("update_period"),
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(80).optional(),
    start: plannerDaySchema.optional(),
    end: plannerDaySchema.optional(),
  }),
  z.object({ op: z.literal("delete_period"), id: z.string().min(1).max(64) }),
  z.object({ op: z.literal("add_class"), slot: plannerClassSchema }),
  z.object({ op: z.literal("delete_class"), id: z.string().min(1).max(64) }),
  z.object({
    op: z.literal("add_discipline_class"),
    discipline: plannerDisciplineSchema,
    slot: plannerClassSchema,
  }),
]);
export type PlannerConfigMutation = z.infer<typeof plannerConfigMutationSchema>;

const timetableSlotSchema = z.object({
  id: z.string().min(1).max(64),
  weekday: z.number().int().min(0).max(6),
  cycle_day: z.number().int().min(0).max(27).optional(),
  start: plannerClockSchema,
  end: z.union([plannerClockSchema, z.literal("")]),
  label: z.string().min(1).max(120),
  detail: z.string().max(120),
});

const timetableCycleDaysSchema = z.union([z.literal(7), z.literal(14), z.literal(21), z.literal(28)]);
const timetableCycleAnchorSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * A timetable is a capability of the source. Studies keeps its own subject operations; Routine and the Timetable
 * source use these narrow intents over the same config.
 */
export const timetableConfigMutationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_cycle"), days: timetableCycleDaysSchema, anchor: timetableCycleAnchorSchema }),
  z.object({ op: z.literal("add_slot"), slot: timetableSlotSchema }),
  z.object({
    op: z.literal("update_slot"),
    id: z.string().min(1).max(64),
    patch: patchSchema(timetableSlotSchema.omit({ id: true })),
  }),
  z.object({ op: z.literal("delete_slot"), id: z.string().min(1).max(64) }),
]);
export type TimetableConfigMutation = z.infer<typeof timetableConfigMutationSchema>;

// Creates a source from a template (shared/templates.ts): born with structure + items.
export const fromTemplateSchema = z.object({
  request_id: z.string().uuid().optional(),
  template_id: z.string().min(1).max(120),
  title: z.string().min(1).max(160).optional(),
  category_ids: z.array(z.string().max(64)).max(LIMITS.categories).default([]),
});
export type FromTemplate = z.infer<typeof fromTemplateSchema>;

export const updateItemSchema = z.object({
  title: z.string().min(1).max(280).optional(),
  kind: z.string().max(32).optional(),
  payload: boundedJson.optional(),
  position: z.number().int().optional(),
  hidden: z.boolean().optional(),
  assignee_id: z.string().min(1).max(64).nullable().optional(),
});
export type UpdateItem = z.infer<typeof updateItemSchema>;

// --- source items (hybrid quick-add: append to the source) ---
export const addItemSchema = z.object({
  request_id: z.string().uuid().optional(),
  // title may start EMPTY: the workout "change split" (N28) creates the NEW session without a name; whoever trains
  // names it later (same pact as seed-workout, whose session.title already has no min). The quick-adds
  // (rhythm/tasks/shopping) still block empty input on the client, so nothing regresses.
  title: z.string().max(280),
  kind: z.string().max(32).optional(),
  payload: boundedJson.optional(), // e.g. {"moment":"manha"} in the rhythm
  assignee_id: z.string().min(1).max(64).nullable().optional(),
});
export type AddItem = z.infer<typeof addItemSchema>;

// ATOMIC + IDEMPOTENT seeding of a newly created workout (guided "how do you train?" setup): all sessions + the
// final config (mode + granularity) in a single transaction, on the worker. Repeating the call (network retry,
// double click) does NOT duplicate: the guard is config.setup === "pending". (Before, the client made one POST per
// session + one config PATCH: a failure midway + retry duplicated.)
export const seedWorkoutSchema = z.object({
  mode: z.enum(["fixed", "sequence"]),
  modality: z.string().max(24).optional(), // gym | running | swimming | cycling | team | other: decides the log
  sessions: z
    .array(
      z.object({
        // title may start EMPTY: setup seeds only the structure (the letters), whoever trains names them later.
        title: z.string().max(280),
        focus: z.string().max(280).optional(),
        dow: z.array(z.number().int().min(0).max(6)).max(7).optional(),
      }),
    )
    .max(20),
});
export type SeedWorkout = z.infer<typeof seedWorkoutSchema>;

// --- calendar ---
// Recurrence mirrors shared/recurrence.ts (RRULE-like, materialized in memory, CONTRACTS §7).
//
// REAL validation, not just format: the regex alone accepted "2026-13-45" and "25:99", impossible dates/times that
// became corrupted events. Here month/day/time must actually exist; `end > start` / `until >= start` are checked in
// superRefine.
function isRealTime(s: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return false;
  const h = Number(m[1]),
    mi = Number(m[2]);
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
}
const hhmm = z
  .string()
  .regex(/^\d{2}:\d{2}$/)
  .refine(isRealTime, { message: "invalid_time" });

export const recurrenceSchema = z.object({
  freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(365).optional(),
  byDays: z.array(z.number().int().min(0).max(6)).optional(),
  until: isoDateStr.optional(),
  count: z.number().int().min(1).max(1000).optional(),
  // Additive (#75): rules from .ics and Google ("2nd Tuesday of the month", "day 15", "in March").
  byWeekdayNth: z
    .array(z.object({ day: z.number().int().min(0).max(6), nth: z.number().int().min(-5).max(5) }))
    .max(7)
    .optional(),
  byMonthDay: z
    .array(
      z
        .number()
        .int()
        .min(-31)
        .max(31)
        .refine((n) => n !== 0),
    )
    .max(31)
    .optional(),
  byMonth: z.array(z.number().int().min(1).max(12)).max(12).optional(),
});
export type RecurrenceInput = z.infer<typeof recurrenceSchema>;

export const createEventSchema = z
  .object({
    source_id: z.string().min(1),
    title: z.string().min(1).max(200),
    location: z.string().max(240).nullable().optional(),
    task_source_id: z.string().min(1).max(64).nullable().optional(),
    event_kind: z.enum(["event", "birthday"]).optional(),
    birth_year: z.number().int().min(1800).max(9999).nullable().optional(),
    assignee_id: z.string().min(1).max(64).nullable().optional(),
    date: isoDateStr,
    start_time: hhmm.nullable().optional(),
    end_time: hhmm.nullable().optional(),
    time_zone: z.string().max(64).refine(isValidTimeZone, { message: "invalid_time_zone" }).nullable().optional(),
    all_day: z.boolean().optional(),
    tone: z.string().max(40).nullable().optional(),
    recurrence: recurrenceSchema.nullable().optional(),
    // email reminder: lead time in days (0/1/2). null = no reminder, which is the normal case.
    remind_days: z
      .union([z.literal(0), z.literal(1), z.literal(2)])
      .nullable()
      .optional(),
  })
  .superRefine((v, ctx) => {
    // `end_time < start_time` is NOT an error: it is an event crossing midnight (night shift, New Year's Eve, a
    // show ending at 00:30). RFC 5545 §3.6.1 only requires the end to be after the start as an INSTANT, never on
    // the same date. What remains invalid is zero duration: see shared/eventTime.ts.
    if (!v.all_day && isEmptyRange(v.start_time, v.end_time))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end_time"], message: "empty_range" });
    if (v.recurrence?.until && v.recurrence.until < v.date)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recurrence", "until"], message: "until_before_start" });
  });
export type CreateEvent = z.infer<typeof createEventSchema>;

export const updateEventSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    location: z.string().max(240).nullable().optional(),
    task_source_id: z.string().min(1).max(64).nullable().optional(),
    event_kind: z.enum(["event", "birthday"]).optional(),
    birth_year: z.number().int().min(1800).max(9999).nullable().optional(),
    assignee_id: z.string().min(1).max(64).nullable().optional(),
    date: isoDateStr.optional(),
    start_time: hhmm.nullable().optional(),
    end_time: hhmm.nullable().optional(),
    time_zone: z.string().max(64).refine(isValidTimeZone, { message: "invalid_time_zone" }).nullable().optional(),
    all_day: z.boolean().optional(),
    tone: z.string().max(40).nullable().optional(),
    recurrence: recurrenceSchema.nullable().optional(),
    // email reminder: lead time in days (0/1/2). null = no reminder, which is the normal case.
    remind_days: z
      .union([z.literal(0), z.literal(1), z.literal(2)])
      .nullable()
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (v.all_day !== true && isEmptyRange(v.start_time, v.end_time))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end_time"], message: "empty_range" });
    if (v.recurrence?.until && v.date && v.recurrence.until < v.date)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recurrence", "until"], message: "until_before_start" });
  });
export type UpdateEvent = z.infer<typeof updateEventSchema>;

// Per-occurrence exception: "this day" vs "the series". cancel removes the day; modify overrides fields.
export const createExceptionSchema = z
  .object({
    series_id: z.string().min(1),
    original_date: isoDateStr,
    action: z.enum(["cancel", "modify"]),
    payload: boundedJson.optional(), // overrides for modify (title/time/tone/date)
  })
  .superRefine((v, ctx) => {
    // The new date of "This day" must be a valid day; the rest of the payload stays free and bounded.
    const date = (v.payload as { date?: unknown } | undefined)?.date;
    if (date !== undefined && !isoDateStr.safeParse(date).success)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", "date"], message: "invalid_date" });
  });
export type CreateException = z.infer<typeof createExceptionSchema>;

// Calendar import/export: the file always goes back to the Worker on commit, instead of trusting the preview that
// came from the client. This way selection and conflicts are recomputed against the current state.
export const agendaIcsPreviewSchema = z.object({
  source_id: z.string().min(1),
  content: z.string().min(1).max(2_000_000),
});
export type AgendaIcsPreviewInput = z.infer<typeof agendaIcsPreviewSchema>;

// The public link the person pastes. The host/scheme filter lives in shared/calendarLink.ts; here we only ensure it
// is text of address size, not a file disguised as a URL.
export const agendaIcsFetchSchema = z.object({
  source_id: z.string().min(1),
  url: z.string().min(1).max(2048),
});
export type AgendaIcsFetchInput = z.infer<typeof agendaIcsFetchSchema>;

export const agendaIcsImportSchema = agendaIcsPreviewSchema.extend({
  selected_ids: z.array(z.string().min(1).max(80)).max(1000),
  conflict_strategy: z.enum(["skip", "keep_both"]),
});
export type AgendaIcsImportInput = z.infer<typeof agendaIcsImportSchema>;

export const agendaIcsExportSchema = z
  .object({
    source_id: z.string().min(1),
    scope: z.enum(["all", "range", "selected"]),
    from: isoDateStr.optional(),
    to: isoDateStr.optional(),
    event_ids: z.array(z.string().min(1).max(100)).max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.scope === "range" && (!v.from || !v.to || v.from > v.to))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["from"], message: "invalid_range" });
    if (v.scope === "selected" && !v.event_ids?.length)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["event_ids"], message: "empty_selection" });
  });
export type AgendaIcsExportInput = z.infer<typeof agendaIcsExportSchema>;

// --- Routine Assistant ---
// The full history belongs to the persisted conversation. The server still limits the context of each inference to
// eight messages; user IDs are not part of the contract received from the client. Ceiling of one message: fits a
// long list pasted at once (a library of ~300 books), not a whole book. The old limit (4 thousand) cut a paste of
// 80 books WITHOUT WARNING: the browser just drops whatever exceeds `maxLength`, so the person saw the list arrive
// halved and had no way to know why. The history follows along: it receives back the message the person just sent,
// and a lower ceiling there would break the next turn with a 400.
export const ASSISTANT_MESSAGE_MAX_LENGTH = 12_000;

export const assistantChatSchema = z.object({
  message: z.string().trim().min(1).max(ASSISTANT_MESSAGE_MAX_LENGTH),
  request_id: z.string().uuid(),
  conversation_id: z.string().uuid().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(ASSISTANT_MESSAGE_MAX_LENGTH),
        signature: z.string().min(16).max(128).optional(),
      }),
    )
    .max(8)
    .default([]),
  // Device reading context: only used to project "today" and never updates the account.
  viewer_tz: z.string().trim().min(1).max(64).refine(isValidTimeZone, "invalid_time_zone").optional(),
  // Language of the current chrome: anchors the response, but does not change account data or preferences.
  locale: z.string().trim().min(2).max(16).optional(),
});
export type AssistantChatInput = z.infer<typeof assistantChatSchema>;

// --- "Writing": folder→page tree (migrations/0004) ---
export const noteKindSchema = z.enum(["folder", "page"]);

export const createNotePageSchema = z.object({
  category_id: z.string().min(1).max(64).nullable().optional(),
  source_id: z.string().min(1).max(64).nullable().optional(),
  kind: noteKindSchema.default("page"),
  title: z.string().max(160).optional(),
  parent_id: z.string().nullable().optional(),
  body: z.string().max(100000).optional(),
});
export type CreateNotePage = z.infer<typeof createNotePageSchema>;

// Autosave sends `body`; renaming sends `title`; moving/reordering sends parent_id/position. Encryption (0019): the
// _enc fields travel alongside the plaintext: during the migration both coexist in the row, and `enc` only becomes
// 1 on commit (after the verified round-trip). Ceilings larger than the plaintext ones because of base64 expansion
// (see the note in "encryption at rest" below).
export const updateNotePageSchema = z.object({
  category_id: z.string().min(1).max(64).nullable().optional(),
  source_id: z.string().min(1).max(64).nullable().optional(),
  title: z.string().max(160).optional(),
  body: z.string().max(100000).optional(),
  title_enc: z.string().max(1500).nullable().optional(),
  body_enc: z.string().max(600000).nullable().optional(),
  parent_id: z.string().nullable().optional(),
  position: z.number().int().optional(),
});
export type UpdateNotePage = z.infer<typeof updateNotePageSchema>;

// --- encryption at rest, phase 1 (migrations/0019) ---
// The worker stores and returns BLOBS: the master key envelope (wrapped by password and by recovery code) and the
// scope key wrapped by the MK. It never decrypts anything, so the limits are on SIZE, not shape. Base64 ciphertext
// inflates (~×1.37 over bytes, and bytes can be ×2–4 over chars in UTF-8): the _enc fields need their own ceiling,
// MUCH larger than the plaintext one.
const envelopeString = z.string().min(1).max(4000); // JSON v1 (kdf+iv+ct) with slack

export const putUserKeysSchema = z.object({
  mk_wrapped_pw: envelopeString,
  mk_wrapped_rc: envelopeString,
});
export type PutUserKeys = z.infer<typeof putUserKeysSchema>;

// account state: 'off' (plaintext), 'migrating' (plaintext and encrypted coexist), 'on' (encrypted only)
export const encStateSchema = z.enum(["off", "migrating", "on"]);
export type EncState = z.infer<typeof encStateSchema>;

export const putEncStateSchema = z.object({ enc_state: encStateSchema });

export const putContentKeySchema = z.object({
  scope: z.string().min(1).max(80), // phase 1: "notes"; future: "source:<id>"
  wrapped_key: envelopeString,
});
export type PutContentKey = z.infer<typeof putContentKeySchema>;

// POST /writing/enc/commit: CAS by hash of the plaintext (CHECKLIST_CIFRA, failure #10). The client sends, per
// page, the hash of the plaintext it ENCRYPTED; the worker only erases that row's plaintext if the hash matches
// what is stored at THIS instant: see shared/plainHash.ts for why. SHA-256 hex (32 bytes) = always 64 chars; the
// array ceiling follows LIMITS.notePages (you cannot ask for more pages than an account can have).
export const encCommitSchema = z.object({
  pages: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        plain_sha256: z
          .string()
          .length(64)
          .regex(/^[0-9a-f]+$/, "hex minúsculo"),
      }),
    )
    .max(LIMITS.notePages),
});
export type EncCommit = z.infer<typeof encCommitSchema>;

export { CURRENCY_CODES, currencySchema } from "./currency";
export type { Currency } from "./currency";

// Finance contracts live in the shared module; these names keep the existing imports.
export {
  FINANCE_CATEGORIES,
  FINANCE_PERIODS,
  FINANCE_CHARGE_KINDS,
  FINANCE_ACCOUNT_KINDS,
  FINANCE_TX_KINDS,
  FINANCE_REPEATS,
  createSubscriptionSchema,
  updateSubscriptionSchema,
  createBookSchema,
  updateBookSchema,
  createAccountSchema,
  updateAccountSchema,
  createTransactionSchema,
  updateTransactionSchema,
} from "./finance/contracts";
export type {
  FinanceCategory,
  FinancePeriod,
  FinanceChargeKind,
  FinanceAccountKind,
  FinanceTxKind,
  FinanceRepeat,
  CreateSubscription,
  UpdateSubscription,
  CreateBook,
  UpdateBook,
  CreateAccount,
  UpdateAccount,
  CreateTransaction,
  UpdateTransaction,
} from "./finance/contracts";

// --- user profile ---
const regionSchema = z
  .string()
  .trim()
  .regex(/^(?:[A-Za-z]{2}|\d{3})$/, "invalid_region")
  .transform((value) => normalizeRegion(value) as string)
  .nullable()
  .optional();
const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, "invalid_time_zone")
  .nullable()
  .optional();
const weekStartSchema = z.number().int().min(0).max(6).nullable().optional();
const hourCycleSchema = z.enum(HOUR_CYCLES).optional();
const dateFormatSchema = z.enum(DATE_FORMATS).optional();

export const updateMeSchema = z
  .object({
    theme: z.string().max(40).optional(),
    color_mode: z.enum(["light", "dark", "auto"]).optional(),
    locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
    display_name: z.string().min(1).max(80).nullable().optional(),
    avatar: z.enum(AVATAR_IDS).nullable().optional(),
    currency: currencySchema.optional(),
    product_metrics_enabled: z.boolean().optional(),
    rhythm_progress_hidden: z.boolean().optional(),
    rhythm_celebrations_hidden: z.boolean().optional(),
    friends_hidden: z.boolean().optional(),
    nudge_push_off: z.boolean().optional(),
    week_start: weekStartSchema, // null = automatic (language/region); 0 = Sunday, 1 = Monday…
    // Account time zone: single source for events, Today, Rhythm, Statistics and quotas. Changed only through here;
    // the device fills it once, at sign-up or on an old account still without a time zone.
    time_zone: z.string().trim().min(1).max(64).refine(isValidTimeZone, "invalid_time_zone").optional(),
  })
  .strict();
export type UpdateMe = z.infer<typeof updateMeSchema>;

/**
 * Technical context of the device. Not a preference chosen in Settings: the client resends it on opening/resuming
 * the session so the cron knows the person's last known time zone.
 */
export const deviceContextSchema = z.object({
  region: regionSchema,
  time_zone: timeZoneSchema,
});
export type DeviceContext = z.infer<typeof deviceContextSchema>;

/**
 * First-use progress stored ON THE ACCOUNT (not in the browser): end of onboarding and dismissed first-visit tips.
 * Only adds; nothing here undoes a milestone.
 */
export const HINT_KEY_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
export const accountProgressSchema = z
  .object({
    onboarded: z.literal(true).optional(),
    hint_seen: z.string().regex(HINT_KEY_PATTERN).optional(),
  })
  .strict()
  .refine((value) => value.onboarded === true || value.hint_seen !== undefined, { message: "nothing_to_update" });
export type AccountProgress = z.infer<typeof accountProgressSchema>;

// --- suggestion channel (beta) ---
// The text is user DATA (CONTRACTS §8): stored verbatim, never becomes an i18n key. trim + min(1) blocks
// empty/whitespace-only submissions; max protects the field (shared/limits.ts).
export const createSuggestionSchema = z.object({
  text: z.string().trim().min(1).max(SUGGESTION_MAX_LENGTH),
});
export type CreateSuggestion = z.infer<typeof createSuggestionSchema>;

// --- auth (MVP: password) ---

// The ~40 most common passwords (public leak lists + pt-BR variants). Short on purpose: blocks any attacker's first
// guess without becoming an annoying "strength meter"; visual feedback stays in the UI. Lowercase comparison covers
// "Password" etc.
const COMMON_PASSWORDS = new Set([
  "12345678",
  "123456789",
  "1234567890",
  "12345678910",
  "87654321",
  "11111111",
  "00000000",
  "1q2w3e4r",
  "1qaz2wsx",
  "qwerty123",
  "qwertyuiop",
  "asdfghjkl",
  "password",
  "password1",
  "password123",
  "passw0rd",
  "p@ssw0rd",
  "abc12345",
  "abcd1234",
  "iloveyou",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "superman",
  "trustno1",
  "letmein1",
  "welcome1",
  "whatever",
  "dragon123",
  "monkey123",
  "master123",
  "shadow123",
  "michael1",
  "senha123",
  "senha1234",
  "minhasenha",
  "mudar123",
  "brasil123",
  "flamengo1",
]);

// ONLY for sign-up and reset: loginSchema stays untouched so as not to lock out people who created an account
// before this rule existed.
export const passwordSchema = z
  .string()
  .min(8, "weak_password")
  .max(256)
  .refine((p) => !COMMON_PASSWORDS.has(p.toLowerCase()), { message: "weak_password" });

export const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(256),
  turnstile_token: z.string().optional(),
});
export type Login = z.infer<typeof loginSchema>;

export const googleLoginSchema = z.object({
  credential: z.string().min(1).max(8192),
  password: z.string().min(8).max(256).optional(),
  display_name: z.string().min(1).max(80).optional(),
  region: regionSchema,
  time_zone: timeZoneSchema,
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
});
export type GoogleLogin = z.infer<typeof googleLoginSchema>;

/** Sign in with Apple from the iOS sheet: the identity token, the raw nonce whose SHA-256 went to
 *  Apple, and the one-time code that lets the server revoke the grant when the account goes. */
export const appleLoginSchema = z.object({
  identity_token: z.string().min(1).max(8192),
  nonce: z.string().regex(/^[a-f0-9]{32,128}$/),
  authorization_code: z.string().min(1).max(2048).optional(),
  password: z.string().min(8).max(256).optional(),
  display_name: z.string().min(1).max(80).optional(),
  region: regionSchema,
  time_zone: timeZoneSchema,
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
});
export type AppleLogin = z.infer<typeof appleLoginSchema>;

/** Web: the password that links an Apple sign-in to the account that already has its address. */
export const appleLinkSchema = z.object({ password: z.string().min(8).max(256) });

export const registerSchema = loginSchema.extend({
  password: passwordSchema, // a NEW account never starts with a password from a leak list
  display_name: z.string().min(1).max(80).optional(),
  region: regionSchema,
  time_zone: timeZoneSchema,
  week_start: weekStartSchema,
  hour_cycle: hourCycleSchema,
  date_format: dateFormatSchema,
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(), // language detected on the client; absent → 'en' in the worker
  turnstile_token: z.string().optional(), // captcha: required by the worker ONLY if TURNSTILE_SECRET_KEY exists
});
export type Register = z.infer<typeof registerSchema>;

// Waitlist for the mobile app (/app). One required field (email, which is how the launch is announced), two one-tap
// choices (system and contact channel) and ONE free field, nothing more: each extra field makes people give up and
// is one more piece of data stored without need.
export const waitlistSchema = z.object({
  // `.trim()` before `.email()`: on phones, pasting the address often brings a space along, and rejecting over an
  // invisible space is the worst rejection there is.
  email: z.string().trim().email().max(254),
  // OPTIONAL at the door (migration 0044): the "which phone?" question moved to the confirmation screen, after
  // submission. It helps decide which store comes first, but is not needed to notify anyone, and asking for one
  // more decision before submitting costs people who do not finish.
  platform: z.enum(["android", "ios", "both"]).optional(),
  // HOW to reach the person. 'email' is the default (the one above is enough); the others open the `contact` field.
  // It exists because email alone is a weak channel: it lands in spam, nobody opens it.
  contact_channel: z.enum(["email", "whatsapp", "instagram", "telegram"]).optional(),
  // The number/profile of the chosen channel. Short free text, THE PERSON'S DATA (CONTRACTS §8): never goes through
  // t(), is never interpreted or "fixed", only stored as received.
  contact: z.string().trim().max(120).optional(),
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
  turnstile_token: z.string().optional(), // captcha: required by the worker ONLY if TURNSTILE_SECRET_KEY exists
});
export type Waitlist = z.infer<typeof waitlistSchema>;

/**
 * The complement the CONFIRMATION screen sends: only the system, for an existing row. Never creates a row (the
 * worker only does UPDATE), so it is not a back door into the list without captcha.
 */
export const waitlistPlatformSchema = z.object({
  email: z.string().trim().email().max(254),
  platform: z.enum(["android", "ios", "both"]),
});
export type WaitlistPlatform = z.infer<typeof waitlistPlatformSchema>;

// Password reset in 2 steps: request the link (email only) and confirm (link token + new password, which already
// falls under passwordSchema).
export const resetRequestSchema = z.object({
  email: z.string().email().max(254),
});
export type ResetRequest = z.infer<typeof resetRequestSchema>;

// Encryption (CHECKLIST_CIFRA PR1): same guard (optional but required by the worker) as the logged-in password
// change, here for the "forgot password" path (the client unlocks the old MK with the RECOVERY CODE, not the
// password, which the person no longer has, and sends the new envelope along).
export const resetConfirmSchema = z.object({
  token: z.string().min(1).max(256),
  password: passwordSchema,
  mk_wrapped_pw: envelopeString.optional(),
  mk_wrapped_rc: envelopeString.optional(),
});
export type ResetConfirm = z.infer<typeof resetConfirmSchema>;

// Slice A of reset with recovery code: when /confirm rejects with 422 keys_rewrap_required, the client requests the
// mk_wrapped_rc envelope authenticated by the link TOKEN itself (the person has no session in this flow) to open
// the MK with the recovery code in hand.
export const resetKeysSchema = z.object({
  token: z.string().min(1).max(256),
});
export type ResetKeys = z.infer<typeof resetKeysSchema>;

// Reset by code (app, #82): the six-digit code is only valid together with the account email.
export const resetCodeKeysSchema = z.object({
  email: z.string().trim().email().max(254),
  code: z.string().regex(/^\d{6}$/),
});
export type ResetCodeKeys = z.infer<typeof resetCodeKeysSchema>;
export const resetCodeConfirmSchema = resetCodeKeysSchema.extend({
  password: passwordSchema,
  mk_wrapped_pw: envelopeString.optional(),
  mk_wrapped_rc: envelopeString.optional(),
});
export type ResetCodeConfirm = z.infer<typeof resetCodeConfirmSchema>;

// Change password while LOGGED IN: checks the current one and stores the new one (under passwordSchema).
// current_password is only min(1): it does not go through the common password rule, so as not to lock out accounts
// created before it existed; what validates is verifyPassword against the real hash.
//
// Encryption (CHECKLIST_CIFRA PR1): mk_wrapped_pw/mk_wrapped_rc are OPTIONAL here: an account without encryption
// (most today) never sends them and nothing changes for it. Whoever HAS a key is required by the worker (422
// keys_rewrap_required guard in worker/routes/auth.ts): a new password without a new envelope would leave the
// encrypted content unreadable forever (the old KEK opens nothing else).
export const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(256),
  new_password: passwordSchema,
  mk_wrapped_pw: envelopeString.optional(),
  mk_wrapped_rc: envelopeString.optional(),
});

// Deleting an account is IRREVERSIBLE → re-authenticates with the current password (a stolen cookie is not enough).
// Optional in the schema because accounts without a password identity would have nothing to check; the route
// requires it when there is a password.
export const deleteAccountSchema = z.object({
  current_password: z.string().min(1).max(256).optional(),
});
export type ChangePassword = z.infer<typeof changePasswordSchema>;

// Email confirmation: the token travels in the /verificar?token=... link (auth_tokens purpose='verify').
export const verifyConfirmSchema = z.object({
  token: z.string().min(1).max(256),
});
export type VerifyConfirm = z.infer<typeof verifyConfirmSchema>;

// Password sign-up only creates the session after this code. The old link above still exists for confirmations
// already issued and for the settings screen.
export const signupVerifyConfirmSchema = z.object({
  email: z.string().trim().email().max(254),
  code: z.string().regex(/^\d{6}$/),
});
export type SignupVerifyConfirm = z.infer<typeof signupVerifyConfirmSchema>;

/**
 * Request the unlock code again (password sign-in paused). Confirming uses the same format as the sign-up code: {
 * email, code }.
 */
export const unlockRequestSchema = z.object({ email: z.string().trim().email().max(254) });
export type UnlockRequest = z.infer<typeof unlockRequestSchema>;

// ── SWITCHABLE ROUTINES (routine profiles) ──
// Creating a routine: name + how it STARTS (blank = from scratch, duplicate = clones the current one). `today`
// materializes relative dates (planner) when cloning.
export const createScenarioSchema = z.object({
  name: z.string().min(1).max(60),
  mode: z.enum(["blank", "duplicate"]),
  today: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type CreateScenario = z.infer<typeof createScenarioSchema>;

export const renameScenarioSchema = z.object({ name: z.string().min(1).max(60) });
export type RenameScenario = z.infer<typeof renameScenarioSchema>;

// Switch the ACTIVE routine. null goes back to the implicit "Routine 1".
export const setActiveScenarioSchema = z.object({ scenario_id: z.string().min(1).max(64).nullable() });
export type SetActiveScenario = z.infer<typeof setActiveScenarioSchema>;

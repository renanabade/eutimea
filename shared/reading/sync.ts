import { z } from "zod";
import { addItemSchema, toggleCompletionSchema, updateItemSchema, updateSourceSchema } from "../schemas";
import type { Source, SourceItem, SourceMember } from "../types";

/** Wire contract for the reading replica. Reading flags are first-class state: `highlight`
 * means "lendo agora" and must survive an offline restart just like the read mark. */
export const READING_SYNC_RESOURCES = ["source", "item", "completion", "flag", "track", "daily"] as const;
export type ReadingSyncResource = (typeof READING_SYNC_RESOURCES)[number];
const identity = { operation_id: z.string().uuid(), id: z.string().min(1).max(512), source_id: z.string().uuid() };
const versioned = { ...identity, base_version: z.number().int().positive().safe() };
const nonEmpty = (value: object) => Object.values(value).some((entry) => entry !== undefined);
const readingAdd = addItemSchema.strict();
const readingUpdate = updateItemSchema.strict();
const flag = z
  .object({
    source_key: z.string().min(1).max(512),
    flag: z.literal("highlight"),
    value: z.string().max(64).nullable(),
  })
  .strict();
const trackStatus = z.enum(["want_to_read", "reading", "paused", "abandoned"]);
const trackCreate = z
  .object({
    item_id: z.string().uuid(),
    status: trackStatus,
    page: z.number().int().min(0).nullable().optional(),
    percent: z.number().min(0).max(100).nullable().optional(),
  })
  .strict();
const trackUpdate = z
  .object({
    status: trackStatus.optional(),
    page: z.number().int().min(0).nullable().optional(),
    percent: z.number().min(0).max(100).nullable().optional(),
    finish: z.boolean().optional(),
  })
  .strict()
  .refine(nonEmpty, "empty_update");
const daily = z
  .object({
    track_id: z.string().uuid(),
    local_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    page: z.number().int().min(0).nullable().optional(),
    percent: z.number().min(0).max(100).nullable().optional(),
  })
  .strict();

export const readingSyncOperationSchema = z.discriminatedUnion("type", [
  z.object({ ...identity, type: z.literal("item.create"), base_version: z.null(), data: readingAdd }).strict(),
  z
    .object({ ...versioned, type: z.literal("item.update"), data: readingUpdate.refine(nonEmpty, "empty_update") })
    .strict(),
  z.object({ ...versioned, type: z.literal("item.delete") }).strict(),
  z
    .object({
      ...versioned,
      type: z.literal("source.update"),
      data: updateSourceSchema.strict().refine(nonEmpty, "empty_update"),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("completion.set"),
      base_version: z.number().int().positive().safe().nullable(),
      data: toggleCompletionSchema.strict(),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("flag.set"),
      base_version: z.number().int().positive().safe().nullable(),
      data: flag,
    })
    .strict(),
  z.object({ ...identity, type: z.literal("track.create"), base_version: z.null(), data: trackCreate }).strict(),
  z.object({ ...versioned, type: z.literal("track.update"), data: trackUpdate }).strict(),
  z
    .object({
      ...identity,
      type: z.literal("daily.set"),
      base_version: z.number().int().positive().safe().nullable(),
      data: daily,
    })
    .strict(),
]);
export type ReadingSyncOperation = z.infer<typeof readingSyncOperationSchema>;
export type ReadingLocalChange = {
  [K in ReadingSyncOperation["type"]]: Omit<
    Extract<ReadingSyncOperation, { type: K }>,
    "operation_id" | "base_version"
  >;
}[ReadingSyncOperation["type"]];
const cursor = z.number().int().min(0).safe();
export const readingSyncPullSchema = z
  .object({ after: cursor.default(0), until: cursor.optional(), limit: z.number().int().min(1).max(100).default(50) })
  .strict();
export type ReadingSyncPull = z.infer<typeof readingSyncPullSchema>;
export type ReadingSourceDocument = Omit<Source, "items" | "type"> & { type: "reading_list"; members?: SourceMember[] };
export type ReadingCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};
export type ReadingFlagDocument = {
  source_key: string;
  source_id: string;
  flag: "highlight";
  value: string;
  updated_at: string;
  user_id: string;
};
export type ReadingTrackDocument = {
  id: string;
  user_id: string;
  source_id: string;
  item_id: string;
  status: "want_to_read" | "reading" | "paused" | "finished" | "abandoned";
  progress_page: number | null;
  progress_percent: number | null;
  started_at: string;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
};
export type ReadingDailyDocument = {
  track_id: string;
  user_id: string;
  local_date: string;
  page: number | null;
  percent: number | null;
  created_at: string;
  updated_at: string;
};
export type ReadingSyncDocument = { id: string; source_id: string; version: number } & (
  | { resource: ReadingSyncResource; deleted: true; data: null }
  | { resource: "source"; deleted: false; data: ReadingSourceDocument }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "completion"; deleted: false; data: ReadingCompletionDocument }
  | { resource: "flag"; deleted: false; data: ReadingFlagDocument }
  | { resource: "track"; deleted: false; data: ReadingTrackDocument }
  | { resource: "daily"; deleted: false; data: ReadingDailyDocument }
);
export interface ReadingSyncPage {
  documents: ReadingSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
}
export type ReadingSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: ReadingSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: ReadingSyncDocument | null };

import { z } from "zod";
import { addItemSchema, setFlagSchema, toggleCompletionSchema, updateItemSchema, updateSourceSchema } from "../schemas";
import type { Source, SourceItem, SourceMember } from "../types";
export const WORKOUT_SYNC_RESOURCES = ["source", "item", "completion", "flag"] as const;
export type WorkoutSyncResource = (typeof WORKOUT_SYNC_RESOURCES)[number];
const identity = { operation_id: z.string().uuid(), id: z.string().min(1).max(512), source_id: z.string().uuid() },
  versioned = { ...identity, base_version: z.number().int().positive().safe() },
  changed = (v: object) => Object.values(v).some((x) => x !== undefined);
const workoutPayload = z.record(z.string(), z.unknown());
const flag = setFlagSchema.strict();
export const workoutSyncOperationSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...identity,
      type: z.literal("item.create"),
      base_version: z.null(),
      data: addItemSchema.strict().extend({ payload: workoutPayload.optional() }),
    })
    .strict(),
  z
    .object({
      ...versioned,
      type: z.literal("item.update"),
      data: updateItemSchema.strict().extend({ payload: workoutPayload.optional() }).refine(changed, "empty_update"),
    })
    .strict(),
  z.object({ ...versioned, type: z.literal("item.delete") }).strict(),
  z
    .object({
      ...versioned,
      type: z.literal("source.update"),
      data: updateSourceSchema.strict().refine(changed, "empty_update"),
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
]);
export type WorkoutSyncOperation = z.infer<typeof workoutSyncOperationSchema>;
export type WorkoutLocalChange = {
  [K in WorkoutSyncOperation["type"]]: Omit<
    Extract<WorkoutSyncOperation, { type: K }>,
    "operation_id" | "base_version"
  >;
}[WorkoutSyncOperation["type"]];
const cursor = z.number().int().min(0).safe();
export const workoutSyncPullSchema = z
  .object({ after: cursor.default(0), until: cursor.optional(), limit: z.number().int().min(1).max(100).default(50) })
  .strict();
export type WorkoutSyncPull = z.infer<typeof workoutSyncPullSchema>;
export type WorkoutSourceDocument = Omit<Source, "items" | "type"> & { type: "workout"; members?: SourceMember[] };
export type WorkoutCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};
export type WorkoutFlagDocument = {
  source_key: string;
  source_id: string;
  flag: string;
  value: string;
  updated_at: string;
  user_id: string;
};
export type WorkoutSyncDocument = { id: string; source_id: string; version: number } & (
  | { resource: WorkoutSyncResource; deleted: true; data: null }
  | { resource: "source"; id: string; source_id: string; version: number; deleted: false; data: WorkoutSourceDocument }
  | { resource: "item"; id: string; source_id: string; version: number; deleted: false; data: SourceItem }
  | {
      resource: "completion";
      id: string;
      source_id: string;
      version: number;
      deleted: false;
      data: WorkoutCompletionDocument;
    }
  | { resource: "flag"; id: string; source_id: string; version: number; deleted: false; data: WorkoutFlagDocument }
);
export interface WorkoutSyncPage {
  documents: WorkoutSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
}
export type WorkoutSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: WorkoutSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: WorkoutSyncDocument | null };

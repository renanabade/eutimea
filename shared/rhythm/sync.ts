import { z } from "zod";
import { addItemSchema, toggleCompletionSchema, updateItemSchema, updateSourceSchema } from "../schemas";
import type { Source, SourceItem, SourceMember } from "../types";
export const RHYTHM_SYNC_RESOURCES = ["source", "item", "completion"] as const;
export type RhythmSyncResource = (typeof RHYTHM_SYNC_RESOURCES)[number];
const identity = { operation_id: z.string().uuid(), id: z.string().min(1).max(512), source_id: z.string().uuid() },
  versioned = { ...identity, base_version: z.number().int().positive().safe() },
  changed = (v: object) => Object.values(v).some((x) => x !== undefined);
const rhythmPayload = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
  if (value.moment !== undefined && !["manha", "tarde", "noite"].includes(String(value.moment)))
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_moment" });
  if (
    value.dow !== undefined &&
    (!Array.isArray(value.dow) || value.dow.some((day) => !Number.isInteger(day) || Number(day) < 0 || Number(day) > 6))
  )
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_weekday" });
});
const create = addItemSchema.strict().extend({ payload: rhythmPayload.optional() }),
  update = updateItemSchema.strict().extend({ payload: rhythmPayload.optional() });
export const rhythmSyncOperationSchema = z.discriminatedUnion("type", [
  z.object({ ...identity, type: z.literal("item.create"), base_version: z.null(), data: create }).strict(),
  z.object({ ...versioned, type: z.literal("item.update"), data: update.refine(changed, "empty_update") }).strict(),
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
]);
export type RhythmSyncOperation = z.infer<typeof rhythmSyncOperationSchema>;
export type RhythmLocalChange = {
  [K in RhythmSyncOperation["type"]]: Omit<Extract<RhythmSyncOperation, { type: K }>, "operation_id" | "base_version">;
}[RhythmSyncOperation["type"]];
export const rhythmSyncPullSchema = z
  .object({
    after: z.number().int().min(0).safe().default(0),
    until: z.number().int().min(0).safe().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export type RhythmSyncPull = z.infer<typeof rhythmSyncPullSchema>;
export type RhythmSourceDocument = Omit<Source, "items" | "type"> & { type: "rhythm"; members?: SourceMember[] };
export type RhythmCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};
export type RhythmSyncDocument = { id: string; source_id: string; version: number } & (
  | { resource: RhythmSyncResource; deleted: true; data: null }
  | { resource: "source"; deleted: false; data: RhythmSourceDocument }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "completion"; deleted: false; data: RhythmCompletionDocument }
);
export interface RhythmSyncPage {
  documents: RhythmSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
}
export type RhythmSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: RhythmSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: RhythmSyncDocument | null };

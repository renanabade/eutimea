import { z } from "zod";
import { addItemSchema, toggleCompletionSchema, updateItemSchema, updateSourceSchema } from "../schemas";
import type { Source, SourceItem, SourceMember } from "../types";

export const CYCLE_SYNC_RESOURCES = ["source", "item", "completion"] as const;
export type CycleSyncResource = (typeof CYCLE_SYNC_RESOURCES)[number];
const identity = { operation_id: z.string().uuid(), id: z.string().min(1).max(512), source_id: z.string().uuid() };
const versioned = { ...identity, base_version: z.number().int().positive().safe() };
const changed = (value: object) => Object.values(value).some((entry) => entry !== undefined);
const cyclePayload = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
  if (value.freq !== undefined && !["diaria", "semanal", "quinzenal", "mensal"].includes(String(value.freq))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_frequency" });
  }
  if (value.dow !== undefined) {
    const days = Array.isArray(value.dow) ? value.dow : [value.dow];
    if (days.some((day) => !Number.isInteger(day) || Number(day) < 0 || Number(day) > 6))
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_weekday" });
  }
  if (value.cycle !== undefined && value.cycle !== "") {
    const weeks = Array.isArray(value.cycle) ? value.cycle : [value.cycle];
    if (weeks.some((week) => !Number.isInteger(week) || Number(week) < 1 || Number(week) > 52))
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_cycle_week" });
  }
});
const create = addItemSchema.strict().extend({ payload: cyclePayload.optional() });
const update = updateItemSchema.strict().extend({ payload: cyclePayload.optional() });
export const cycleSyncOperationSchema = z.discriminatedUnion("type", [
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
export type CycleSyncOperation = z.infer<typeof cycleSyncOperationSchema>;
export type CycleLocalChange = {
  [K in CycleSyncOperation["type"]]: Omit<Extract<CycleSyncOperation, { type: K }>, "operation_id" | "base_version">;
}[CycleSyncOperation["type"]];
const cursor = z.number().int().min(0).safe();
export const cycleSyncPullSchema = z
  .object({ after: cursor.default(0), until: cursor.optional(), limit: z.number().int().min(1).max(100).default(50) })
  .strict();
export type CycleSyncPull = z.infer<typeof cycleSyncPullSchema>;
export type CycleSourceDocument = Omit<Source, "items" | "type"> & { type: "cycle"; members?: SourceMember[] };
export type CycleCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};
export type CycleSyncDocument = { id: string; source_id: string; version: number } & (
  | { resource: CycleSyncResource; deleted: true; data: null }
  | { resource: "source"; deleted: false; data: CycleSourceDocument }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "completion"; deleted: false; data: CycleCompletionDocument }
);
export interface CycleSyncPage {
  documents: CycleSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
}
export type CycleSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: CycleSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: CycleSyncDocument | null };

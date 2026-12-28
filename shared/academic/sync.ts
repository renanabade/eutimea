import { z } from "zod";
import {
  addItemSchema,
  toggleCompletionSchema,
  updateItemSchema,
  updateSourceSchema,
  plannerConfigMutationSchema,
  timetableConfigMutationSchema,
} from "../schemas";
import type { Source, SourceItem } from "../types";

export const ACADEMIC_SOURCE_TYPES = ["planner", "timetable"] as const;
export type AcademicSourceType = (typeof ACADEMIC_SOURCE_TYPES)[number];
export const ACADEMIC_SYNC_RESOURCES = ["source", "item", "completion"] as const;
export type AcademicSyncResource = (typeof ACADEMIC_SYNC_RESOURCES)[number];

const id = z.string().min(1).max(512);
const sourceId = z.string().uuid();
const base = z.number().int().nonnegative().safe();
const identity = { operation_id: z.string().uuid(), id, source_id: sourceId };
const versioned = { ...identity, base_version: base };
const changed = (value: object) => Object.values(value).some((entry) => entry !== undefined);

export const academicSyncOperationSchema = z.discriminatedUnion("type", [
  z
    .object({ ...identity, type: z.literal("item.create"), base_version: z.null(), data: addItemSchema.strict() })
    .strict(),
  z
    .object({
      ...versioned,
      type: z.literal("item.update"),
      data: updateItemSchema.strict().refine(changed, "empty_update"),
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
      ...versioned,
      type: z.literal("planner.config"),
      data: z
        .object({ source_type: z.literal("planner"), mutations: z.array(plannerConfigMutationSchema).min(1).max(100) })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...versioned,
      type: z.literal("timetable.config"),
      data: z
        .object({
          source_type: z.enum(["timetable", "cycle"]),
          mutations: z.array(timetableConfigMutationSchema).min(1).max(100),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("completion.set"),
      base_version: base.nullable(),
      data: toggleCompletionSchema.strict(),
    })
    .strict(),
]);
export type AcademicSyncOperation = z.infer<typeof academicSyncOperationSchema>;
export type AcademicLocalChange = {
  [K in AcademicSyncOperation["type"]]: Omit<
    Extract<AcademicSyncOperation, { type: K }>,
    "operation_id" | "base_version"
  >;
}[AcademicSyncOperation["type"]];

export const academicSyncPullSchema = z
  .object({
    after: z.number().int().min(0).safe().default(0),
    until: z.number().int().min(0).safe().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export type AcademicSyncPull = z.infer<typeof academicSyncPullSchema>;

export type AcademicSourceDocument = Omit<Source, "items" | "type"> & {
  type: AcademicSourceType;
  config_version: number;
};
export type AcademicCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};
export type AcademicSyncDocument = {
  resource: AcademicSyncResource;
  id: string;
  source_id: string;
  version: number;
} & (
  | { resource: "source"; deleted: false; data: AcademicSourceDocument }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "completion"; deleted: false; data: AcademicCompletionDocument }
  | { resource: AcademicSyncResource; deleted: true; data: null }
);
export type AcademicSyncPage = {
  documents: AcademicSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
};
export type AcademicSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: AcademicSyncResource;
      id: string;
      version: number;
      config_version?: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: AcademicSyncDocument | null };

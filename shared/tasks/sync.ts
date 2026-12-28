import { z } from "zod";
import { addItemSchema, toggleCompletionSchema, updateItemSchema, updateSourceSchema } from "../schemas";
import type { Source, SourceItem, SourceMember } from "../types";

export const TASK_SYNC_RESOURCES = ["source", "item", "completion"] as const;
export type TaskSyncResource = (typeof TASK_SYNC_RESOURCES)[number];

const operationIdentity = {
  operation_id: z.string().uuid(),
  id: z.string().min(1).max(512),
  source_id: z.string().uuid(),
};
const changedIdentity = { ...operationIdentity, base_version: z.number().int().positive().safe() };
const hasChanges = (value: object) => Object.values(value).some((entry) => entry !== undefined);

export const taskSyncOperationSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...operationIdentity,
      type: z.literal("item.create"),
      base_version: z.null(),
      data: addItemSchema.strict(),
    })
    .strict(),
  z
    .object({
      ...changedIdentity,
      type: z.literal("item.update"),
      data: updateItemSchema.strict().refine(hasChanges, "empty_update"),
    })
    .strict(),
  z.object({ ...changedIdentity, type: z.literal("item.delete") }).strict(),
  z
    .object({
      ...changedIdentity,
      type: z.literal("source.update"),
      data: updateSourceSchema.strict().refine(hasChanges, "empty_update"),
    })
    .strict(),
  z
    .object({
      ...operationIdentity,
      type: z.literal("completion.set"),
      base_version: z.number().int().positive().safe().nullable(),
      data: toggleCompletionSchema.strict(),
    })
    .strict(),
]);
export type TaskSyncOperation = z.infer<typeof taskSyncOperationSchema>;

const cursor = z.number().int().min(0).safe();
export const taskSyncSnapshotCursorSchema = z
  .object({
    source_id: z.string().uuid(),
    source_version: z.number().int().positive().safe(),
    after: cursor,
  })
  .strict();
export type TaskSyncSnapshotCursor = z.infer<typeof taskSyncSnapshotCursorSchema>;
export const taskSyncPullSchema = z
  .object({
    after: cursor.default(0),
    until: cursor.optional(),
    limit: z.number().int().min(1).max(100).default(50),
    snapshot: taskSyncSnapshotCursorSchema.optional(),
  })
  .strict();
export type TaskSyncPull = z.infer<typeof taskSyncPullSchema>;

export type TaskSourceDocument = Omit<Source, "items"> & { members?: SourceMember[] };
export type TaskCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};

export type TaskSyncDocument = { id: string; source_id: string; version: number } & (
  | { resource: TaskSyncResource; deleted: true; data: null }
  | { resource: "source"; deleted: false; data: TaskSourceDocument }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "completion"; deleted: false; data: TaskCompletionDocument }
);

export interface TaskSyncPage {
  documents: TaskSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
  snapshot?: TaskSyncSnapshotCursor;
}

export type TaskSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: TaskSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: TaskSyncDocument | null };

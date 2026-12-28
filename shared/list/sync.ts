import { z } from "zod";
import { addItemSchema, toggleCompletionSchema, updateItemSchema, updateSourceSchema } from "../schemas";
import type { Source, SourceItem, SourceMember } from "../types";

/** Wire types exclusivos da réplica da Lista do dia. Não misturar com Tarefas. */
export const LIST_SYNC_RESOURCES = ["source", "item", "completion"] as const;
export type ListSyncResource = (typeof LIST_SYNC_RESOURCES)[number];

const operationIdentity = {
  operation_id: z.string().uuid(),
  id: z.string().min(1).max(512),
  source_id: z.string().uuid(),
};
const changedIdentity = { ...operationIdentity, base_version: z.number().int().positive().safe() };
const hasChanges = (value: object) => Object.values(value).some((entry) => entry !== undefined);

export const listSyncOperationSchema = z.discriminatedUnion("type", [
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
export type ListSyncOperation = z.infer<typeof listSyncOperationSchema>;
export type ListLocalChange = {
  [K in ListSyncOperation["type"]]: Omit<Extract<ListSyncOperation, { type: K }>, "operation_id" | "base_version">;
}[ListSyncOperation["type"]];

const cursor = z.number().int().min(0).safe();
export const listSyncSnapshotCursorSchema = z
  .object({
    source_id: z.string().uuid(),
    source_version: z.number().int().positive().safe(),
    after: cursor,
  })
  .strict();
export type ListSyncSnapshotCursor = z.infer<typeof listSyncSnapshotCursorSchema>;
export const listSyncPullSchema = z
  .object({
    after: cursor.default(0),
    until: cursor.optional(),
    limit: z.number().int().min(1).max(100).default(50),
    snapshot: listSyncSnapshotCursorSchema.optional(),
  })
  .strict();
export type ListSyncPull = z.infer<typeof listSyncPullSchema>;

export type ListSourceDocument = Omit<Source, "items" | "type"> & { type: "list"; members?: SourceMember[] };
export type ListCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};
export type ListSyncDocument = { id: string; source_id: string; version: number } & (
  | { resource: ListSyncResource; deleted: true; data: null }
  | { resource: "source"; deleted: false; data: ListSourceDocument }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "completion"; deleted: false; data: ListCompletionDocument }
);

export interface ListSyncPage {
  documents: ListSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
  snapshot?: ListSyncSnapshotCursor;
}

export type ListSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: ListSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: ListSyncDocument | null };

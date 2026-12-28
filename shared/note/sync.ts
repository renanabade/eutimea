import { z } from "zod";
import { addItemSchema, updateItemSchema, updateSourceSchema } from "../schemas";
import type { Source, SourceItem } from "../types";
export const NOTE_SOURCE_TYPES = ["note"] as const;
export const noteSyncOperationSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("item.create"),
      operation_id: z.string().uuid(),
      id: z.string().uuid(),
      source_id: z.string().uuid(),
      base_version: z.null(),
      data: addItemSchema.strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("item.update"),
      operation_id: z.string().uuid(),
      id: z.string().uuid(),
      source_id: z.string().uuid(),
      base_version: z.number().int().nonnegative().safe(),
      data: updateItemSchema
        .strict()
        .refine((value) => Object.values(value).some((entry) => entry !== undefined), "empty_update"),
    })
    .strict(),
  z
    .object({
      type: z.literal("item.delete"),
      operation_id: z.string().uuid(),
      id: z.string().uuid(),
      source_id: z.string().uuid(),
      base_version: z.number().int().nonnegative().safe(),
    })
    .strict(),
  z
    .object({
      type: z.literal("source.update"),
      operation_id: z.string().uuid(),
      id: z.string().uuid(),
      source_id: z.string().uuid(),
      base_version: z.number().int().nonnegative().safe(),
      data: updateSourceSchema
        .strict()
        .refine((value) => Object.values(value).some((entry) => entry !== undefined), "empty_update"),
    })
    .strict(),
]);
export type NoteSyncOperation = z.infer<typeof noteSyncOperationSchema>;
export type NoteLocalChange = {
  [K in NoteSyncOperation["type"]]: Omit<Extract<NoteSyncOperation, { type: K }>, "operation_id" | "base_version">;
}[NoteSyncOperation["type"]];
export const noteSyncPullSchema = z
  .object({
    after: z.number().int().nonnegative().safe().default(0),
    until: z.number().int().nonnegative().safe().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export type NoteSyncDocument = { resource: "source" | "item"; id: string; source_id: string; version: number } & (
  | {
      resource: "source";
      deleted: false;
      data: Omit<Source, "items" | "type"> & { type: "note"; config_version: number };
    }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "source" | "item"; deleted: true; data: null }
);
export type NoteSyncPull = { after: number; until?: number; limit: number };
export type NoteSyncPage = {
  documents: NoteSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
};
export type NoteSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: "source" | "item";
      id: string;
      version: number;
      config_version?: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: NoteSyncDocument | null };

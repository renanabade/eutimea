import { z } from "zod";
import {
  addItemSchema,
  shoppingItemPayloadSchema,
  toggleCompletionSchema,
  updateItemSchema,
  updateSourceSchema,
} from "../schemas";
import type { Source, SourceItem, SourceMember } from "../types";

/** Wire types for the shopping replica. Prices and quantities stay in the item payload. */
export const SHOPPING_SYNC_RESOURCES = ["source", "item", "completion"] as const;
export type ShoppingSyncResource = (typeof SHOPPING_SYNC_RESOURCES)[number];
const identity = { operation_id: z.string().uuid(), id: z.string().min(1).max(512), source_id: z.string().uuid() };
const versioned = { ...identity, base_version: z.number().int().positive().safe() };
const changed = (value: object) => Object.values(value).some((entry) => entry !== undefined);
const shoppingAddItem = addItemSchema.strict().extend({ payload: shoppingItemPayloadSchema.optional() });
const shoppingUpdateItem = updateItemSchema.strict().extend({ payload: shoppingItemPayloadSchema.optional() });

export const shoppingSyncOperationSchema = z.discriminatedUnion("type", [
  z.object({ ...identity, type: z.literal("item.create"), base_version: z.null(), data: shoppingAddItem }).strict(),
  z
    .object({ ...versioned, type: z.literal("item.update"), data: shoppingUpdateItem.refine(changed, "empty_update") })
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
]);
export type ShoppingSyncOperation = z.infer<typeof shoppingSyncOperationSchema>;
export type ShoppingLocalChange = {
  [K in ShoppingSyncOperation["type"]]: Omit<
    Extract<ShoppingSyncOperation, { type: K }>,
    "operation_id" | "base_version"
  >;
}[ShoppingSyncOperation["type"]];
const cursor = z.number().int().min(0).safe();
export const shoppingSyncPullSchema = z
  .object({ after: cursor.default(0), until: cursor.optional(), limit: z.number().int().min(1).max(100).default(50) })
  .strict();
export type ShoppingSyncPull = z.infer<typeof shoppingSyncPullSchema>;
export type ShoppingSourceDocument = Omit<Source, "items" | "type"> & { type: "shopping"; members?: SourceMember[] };
export type ShoppingCompletionDocument = {
  source_key: string;
  source_id: string;
  done: true;
  completed_at: string | null;
  updated_at: string;
  user_id: string;
};
export type ShoppingSyncDocument = { id: string; source_id: string; version: number } & (
  | { resource: ShoppingSyncResource; deleted: true; data: null }
  | { resource: "source"; deleted: false; data: ShoppingSourceDocument }
  | { resource: "item"; deleted: false; data: SourceItem }
  | { resource: "completion"; deleted: false; data: ShoppingCompletionDocument }
);
export interface ShoppingSyncPage {
  documents: ShoppingSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
}
export type ShoppingSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: ShoppingSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: ShoppingSyncDocument | null };

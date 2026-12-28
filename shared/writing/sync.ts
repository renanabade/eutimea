import { z } from "zod";
import { createNotePageSchema, updateNotePageSchema } from "../schemas";
import type { NotePage } from "../types";

const identity = { operation_id: z.string().uuid(), id: z.string().uuid() };
const version = z.number().int().nonnegative().safe();
const changed = (value: object) => Object.values(value).some((entry) => entry !== undefined);
export const writingSyncOperationSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...identity,
      type: z.literal("page.create"),
      base_version: z.null(),
      data: createNotePageSchema.strict(),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("page.update"),
      base_version: version,
      data: updateNotePageSchema.strict().refine(changed, "empty_update"),
    })
    .strict(),
  z.object({ ...identity, type: z.literal("page.delete"), base_version: version }).strict(),
]);
export type WritingSyncOperation = z.infer<typeof writingSyncOperationSchema>;
export type WritingLocalChange = {
  [K in WritingSyncOperation["type"]]: Omit<
    Extract<WritingSyncOperation, { type: K }>,
    "operation_id" | "base_version"
  >;
}[WritingSyncOperation["type"]];
export const writingSyncPullSchema = z
  .object({
    after: z.number().int().nonnegative().safe().default(0),
    until: z.number().int().nonnegative().safe().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export type WritingSyncPull = z.infer<typeof writingSyncPullSchema>;
export type WritingSyncDocument = { resource: "page"; id: string; version: number } & (
  { deleted: false; data: NotePage } | { deleted: true; data: null }
);
export type WritingSyncPage = {
  documents: WritingSyncDocument[];
  accessible_page_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
};
export type WritingSyncResult =
  | { status: "applied"; operation_id: string; resource: "page"; id: string; version: number; duplicate: boolean }
  | { status: "conflict"; operation_id: string; current: WritingSyncDocument | null; proposed: WritingSyncOperation };

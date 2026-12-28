import { z } from "zod";
import { createCategorySchema, updateCategorySchema } from "../schemas";
import type { Category, Scenario } from "../types";
const identity = { operation_id: z.string().uuid(), id: z.string().uuid() },
  version = z.number().int().nonnegative().safe(),
  changed = (v: object) => Object.values(v).some((x) => x !== undefined);
export const organizationSyncOperationSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...identity,
      type: z.literal("category.create"),
      base_version: z.null(),
      data: createCategorySchema.strict(),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("category.update"),
      base_version: version,
      data: updateCategorySchema.strict().refine(changed, "empty_update"),
    })
    .strict(),
  z.object({ ...identity, type: z.literal("category.delete"), base_version: version }).strict(),
  z
    .object({
      ...identity,
      type: z.literal("scenario.create"),
      base_version: z.null(),
      data: z.object({ name: z.string().trim().min(1).max(80) }).strict(),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("scenario.rename"),
      base_version: version,
      data: z.object({ name: z.string().trim().min(1).max(80) }).strict(),
    })
    .strict(),
  z.object({ ...identity, type: z.literal("scenario.delete"), base_version: version }).strict(),
  z
    .object({
      operation_id: z.string().uuid(),
      id: z.string().min(1).max(64),
      type: z.literal("active.set"),
      base_version: version,
      data: z.object({ scenario_id: z.string().uuid().nullable() }).strict(),
    })
    .strict(),
]);
export type OrganizationSyncOperation = z.infer<typeof organizationSyncOperationSchema>;
export type OrganizationLocalChange = {
  [K in OrganizationSyncOperation["type"]]: Omit<
    Extract<OrganizationSyncOperation, { type: K }>,
    "operation_id" | "base_version"
  >;
}[OrganizationSyncOperation["type"]];
export type OrganizationResource = "category" | "scenario" | "active";
export const organizationSyncPullSchema = z
  .object({
    after: z.number().int().nonnegative().safe().default(0),
    until: z.number().int().nonnegative().safe().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export type OrganizationSyncPull = z.infer<typeof organizationSyncPullSchema>;
export type OrganizationDocument = { resource: OrganizationResource; id: string; version: number } & (
  { deleted: false; data: Category | Scenario | { scenario_id: string | null } } | { deleted: true; data: null }
);
export type OrganizationPage = { documents: OrganizationDocument[]; after: number; until: number; has_more: boolean };
export type OrganizationResult =
  | {
      status: "applied";
      operation_id: string;
      resource: OrganizationResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: OrganizationDocument | null };

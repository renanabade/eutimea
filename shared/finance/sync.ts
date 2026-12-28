import { z } from "zod";
import {
  createAccountSchema,
  createBookSchema,
  createSubscriptionSchema,
  createTransactionSchema,
  updateAccountSchema,
  updateBookSchema,
  updateSubscriptionSchema,
  updateTransactionSchema,
  FINANCE_CHARGE_KINDS,
  type Account,
  type Book,
  type Subscription,
  type Transaction,
} from "./contracts";

export const FINANCE_SYNC_RESOURCES = ["book", "account", "transaction", "subscription"] as const;
export type FinanceSyncResource = (typeof FINANCE_SYNC_RESOURCES)[number];

const identity = {
  operation_id: z.string().uuid(),
  // Stable ID chosen by the client before the first write/encryption.
  id: z.string().uuid(),
};
const create = { ...identity, base_version: z.null() };
const change = { ...identity, base_version: z.number().int().positive().safe() };
const hasChanges = (data: object) => Object.values(data).some((value) => value !== undefined);

export const financeSyncOperationSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...create,
      type: z.literal("book.create"),
      data: createBookSchema.strict(),
    })
    .strict(),
  z
    .object({
      ...change,
      type: z.literal("book.update"),
      data: updateBookSchema.strict().refine(hasChanges, "empty_update"),
    })
    .strict(),
  z.object({ ...change, type: z.literal("book.delete") }).strict(),
  z
    .object({
      ...create,
      type: z.literal("account.create"),
      data: createAccountSchema.strict(),
    })
    .strict(),
  z
    .object({
      ...change,
      type: z.literal("account.update"),
      data: updateAccountSchema.strict().refine(hasChanges, "empty_update"),
    })
    .strict(),
  z.object({ ...change, type: z.literal("account.delete") }).strict(),
  z
    .object({
      ...create,
      type: z.literal("transaction.create"),
      data: createTransactionSchema.strict(),
    })
    .strict(),
  z
    .object({
      ...change,
      type: z.literal("transaction.update"),
      data: updateTransactionSchema.strict().refine(hasChanges, "empty_update"),
    })
    .strict(),
  z.object({ ...change, type: z.literal("transaction.delete") }).strict(),
  z
    .object({
      ...create,
      type: z.literal("subscription.create"),
      data: createSubscriptionSchema.strict(),
    })
    .strict(),
  z
    .object({
      ...change,
      type: z.literal("subscription.update"),
      data: updateSubscriptionSchema.strict().refine(hasChanges, "empty_update"),
    })
    .strict(),
  z.object({ ...change, type: z.literal("subscription.delete") }).strict(),
]);
export type FinanceSyncOperation = z.infer<typeof financeSyncOperationSchema>;

const cursor = z.number().int().min(0).safe();
export const financeSyncPullSchema = z
  .object({
    after: cursor.default(0),
    until: cursor.optional(),
    limit: z.number().int().min(1).max(100).default(50),
    with_watermark: z.literal(true).optional(),
  })
  .strict();

export interface FinanceSyncSnapshotRequest {
  after: number;
  limit: number;
  fence?: { until: number; revision: number };
  operations: FinanceSyncOperation[];
}

// Preserve z.input: the transport may omit fields that receive defaults.
export const financeSyncSnapshotSchema = z
  .object({
    after: cursor.default(0),
    limit: z.number().int().min(1).max(100).default(100),
    fence: z.object({ until: cursor, revision: cursor }).strict().optional(),
    operations: z
      .array(financeSyncOperationSchema)
      .max(50)
      .refine(
        (operations) => new Set(operations.map((op) => op.operation_id)).size === operations.length,
        "duplicate_operation_id",
      )
      .default([]),
  })
  .strict();

export type FinanceSyncDocument = { id: string; version: number } & (
  | { resource: FinanceSyncResource; deleted: true; data: null }
  | { resource: "book"; deleted: false; data: Book & { created_at: string } }
  // Balances and statements are derived from the entries, not replica sources.
  | {
      resource: "account";
      deleted: false;
      data: Omit<Account, "balance_cents" | "invoice_cents"> & { position: number; created_at: string };
    }
  | { resource: "transaction"; deleted: false; data: Transaction & { created_at: string } }
  | { resource: "subscription"; deleted: false; data: Subscription }
);

// Validate before persisting a page or advancing the cursor. An incomplete response
// must not replace the device's last intact copy.
const storedIdentity = { id: z.string().uuid(), created_at: z.string().min(1) };
const versioned = { id: z.string().uuid(), version: z.number().int().positive().safe() };
export const financeSyncDocumentSchema: z.ZodType<FinanceSyncDocument> = z
  .union([
    z
      .object({ ...versioned, resource: z.enum(FINANCE_SYNC_RESOURCES), deleted: z.literal(true), data: z.null() })
      .strict(),
    z
      .object({
        ...versioned,
        resource: z.literal("book"),
        deleted: z.literal(false),
        data: createBookSchema
          .extend({
            ...storedIdentity,
            name: z.string().max(60),
            currency: z.string(),
            is_default: z.boolean(),
            position: z.number().int(),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...versioned,
        resource: z.literal("account"),
        deleted: z.literal(false),
        data: createAccountSchema
          .required()
          .extend({ ...storedIdentity, position: z.number().int() })
          .strict(),
      })
      .strict(),
    z
      .object({
        ...versioned,
        resource: z.literal("transaction"),
        deleted: z.literal(false),
        data: createTransactionSchema.required().extend(storedIdentity).strict(),
      })
      .strict(),
    z
      .object({
        ...versioned,
        resource: z.literal("subscription"),
        deleted: z.literal(false),
        data: createSubscriptionSchema
          .required()
          .extend({
            ...storedIdentity,
            currency: z.string(),
            charge_kind: z.enum(FINANCE_CHARGE_KINDS).default("subscription"),
          })
          .strict(),
      })
      .strict(),
  ])
  .refine((doc) => doc.deleted || doc.data.id === doc.id, "document_identity_mismatch");

export interface FinanceSyncPage {
  documents: FinanceSyncDocument[];
  /** Last delivered sequence; advances to until on completion, even with no documents. */
  after: number;
  /** Fixed upper bound of the window, kept on the following pages. */
  until: number;
  has_more: boolean;
  /** Present only when requested: documents and current clock were read together. */
  caught_up?: boolean;
  /**
   * Window the server delivered: "full" (Premium) or "month:YYYY-MM" (free preview, only that
   *  month's entries). Absent on an old server = "full". If it changes, the replica redoes the snapshot.
   */
  scope?: string;
}

export type FinanceSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: FinanceSyncResource;
      id: string;
      version: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: FinanceSyncDocument | null };

export interface FinanceSyncSnapshotPage extends FinanceSyncPage {
  /** Owner's highest version, including still-retained deletions. */
  revision: number;
  receipts: Array<{ operation_id: string; result: Extract<FinanceSyncResult, { status: "applied" }> | null }>;
}

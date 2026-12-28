import { capability } from "./catalog";
import type { Checkpoint } from "./store";

/** One write the model asked for: a single call or one operation of a batch. */
export type WriteOp = { name: string; args: unknown };
type Record_ = Record<string, unknown>;
const record = (value: unknown): Record_ =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record_) : {};
const list = (value: unknown) => (Array.isArray(value) ? value : []);

/** Marking progress (done/undone) is one tap away from undoing and never asks for the card. */
const isMark = (name: string) =>
  name === "complete_item" || name === "reopen_item" || name === "workout_flag_set" || name.endsWith("_completion_set");

/** Older tools that create exactly one new thing. */
const SINGLE_CREATES = new Set([
  "create_task",
  "create_list_item",
  "create_shopping_item",
  "create_event",
  "create_workout_session",
  "add_workout_exercise",
  "create_source",
  "finance_log_expense",
  "finance_log_income",
]);

/** How many new things a write creates, or null when it changes data that already exists. */
export function createdCount(op: WriteOp): number | null {
  const args = record(op.args);
  if (op.name.endsWith("_create") || SINGLE_CREATES.has(op.name)) return 1;
  if (op.name === "add_rhythm_items" || op.name === "study_schedule") return Math.max(1, list(args.items).length);
  if (op.name === "upsert_timetable_slots") return Math.max(1, list(args.slots).length);
  if (op.name === "upsert_weekly_blocks")
    return Math.max(
      1,
      list(args.days).reduce((sum: number, day) => sum + list(record(day).blocks).length, 0),
    );
  // A series always lays out several dated occurrences.
  if (op.name === "study_series") return 4;
  return null;
}

/** A domain "X.create" whose "X.delete" exists can be undone exactly; so can the older single
 *  creates that return the new id. Anything else goes through the card instead of an Undo. */
const DOMAIN_CREATE = /^[a-z]+_[a-z]+_create$/;
const UNDO_BY_ID: Record<string, (args: Record_, resource: Record_) => WriteOp | null> = {
  create_task: (args, resource) =>
    typeof resource.id === "string"
      ? { name: "delete_item", args: { source_id: args.source_id, item_id: resource.id } }
      : null,
  create_list_item: (args, resource) =>
    typeof resource.id === "string"
      ? { name: "delete_item", args: { source_id: args.source_id, item_id: resource.id } }
      : null,
  create_shopping_item: (args, resource) =>
    typeof resource.id === "string"
      ? { name: "delete_item", args: { source_id: args.source_id, item_id: resource.id } }
      : null,
  create_event: (_args, resource) =>
    typeof resource.id === "string" ? { name: "delete_event", args: { event_id: resource.id } } : null,
  finance_log_expense: (_args, resource) => {
    const installments = record(resource.installments),
      transaction = record(resource.transaction);
    if (typeof installments.id === "string")
      return { name: "finance_delete_subscription", args: { id: installments.id } };
    const id =
      typeof transaction.id === "string" ? transaction.id : typeof resource.id === "string" ? resource.id : null;
    return id ? { name: "finance_delete_transaction", args: { id } } : null;
  },
  finance_log_income: (_args, resource) =>
    typeof resource.id === "string" ? { name: "finance_delete_transaction", args: { id: resource.id } } : null,
};
export function undoable(name: string) {
  return name in UNDO_BY_ID || (DOMAIN_CREATE.test(name) && !!capability(name.replace(/_create$/, "_delete")));
}
/** The exact inverse of a creation that was applied, built from its arguments and receipt. */
export function undoFor(op: WriteOp, resource: unknown): WriteOp | null {
  const args = record(op.args),
    result = record(resource);
  if (op.name in UNDO_BY_ID) return UNDO_BY_ID[op.name]!(args, result);
  if (!DOMAIN_CREATE.test(op.name) || typeof args.id !== "string" || typeof args.type !== "string") return null;
  const name = op.name.replace(/_create$/, "_delete");
  if (!capability(name)) return null;
  return {
    name,
    args: {
      type: args.type.replace(/\.create$/, ".delete"),
      id: args.id,
      ...(typeof args.source_id === "string" ? { source_id: args.source_id } : {}),
      // Item deletes resolve the current version on the server (an edit after creation would make the
      // creation's version stale); the other domains need the version the creation returned.
      ...(!args.type.startsWith("item.") && typeof result.version === "number" ? { base_version: result.version } : {}),
    },
  };
}

/** Sources this run created (the person already approved creating them, through the card). */
function createdSources(c: Pick<Checkpoint, "effects">) {
  return new Set(
    c.effects
      .filter((effect) => effect.capability === "create_source")
      .map((effect) => record(effect.resource).source_id)
      .filter((id): id is string => typeof id === "string"),
  );
}

/**
 * Product decision (27/10): the card is required to change, archive or remove existing data (even
 * one item), for anything created from an attached file, and for creating four or more items in
 * one request. One to three new items without a file go straight through and can be undone.
 */
export function confirmationRequired(
  c: Pick<Checkpoint, "effects" | "documents" | "direct_creations">,
  ops: WriteOp[],
): boolean {
  const building = createdSources(c);
  let creations = c.direct_creations ?? 0;
  for (const op of ops) {
    const entry = capability(op.name);
    if (!entry || !["common_write", "destructive_write"].includes(entry.risk)) continue;
    if (entry.risk === "destructive_write") return true;
    if (isMark(op.name)) continue;
    // Filling a source this run created is part of creating it.
    const target = record(op.args).source_id;
    if (typeof target === "string" && building.has(target)) continue;
    const count = createdCount(op);
    if (count === null || c.documents?.length || !undoable(op.name)) return true;
    creations += count;
  }
  return creations >= 4;
}

/** After a write applied without the card: count it and keep its exact inverse for Undo. */
export function recordDirectWrite(c: Checkpoint, op: WriteOp, resource: unknown) {
  if (isMark(op.name)) return;
  const target = record(op.args).source_id;
  if (typeof target === "string" && createdSources(c).has(target)) return;
  const count = createdCount(op);
  if (count === null) return;
  c.direct_creations = (c.direct_creations ?? 0) + count;
  const inverse = undoFor(op, resource);
  if (inverse) c.undo_ops = [...(c.undo_ops ?? []), inverse];
}

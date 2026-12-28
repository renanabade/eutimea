import { z } from "zod";
import { createEventSchema, createExceptionSchema, updateEventSchema, updateSourceSchema } from "../schemas";
import type { AgendaEvent, Source } from "../types";

export const AGENDA_SYNC_RESOURCES = ["source", "event", "exception"] as const;
export type AgendaSyncResource = (typeof AGENDA_SYNC_RESOURCES)[number];

const id = z.string().min(1).max(512);
const sourceId = z.string().uuid();
const baseVersion = z.number().int().nonnegative().safe();
const identity = { operation_id: z.string().uuid(), id, source_id: sourceId };
const versioned = { ...identity, base_version: baseVersion };
const changed = (value: object) => Object.values(value).some((entry) => entry !== undefined);

export const agendaSyncOperationSchema = z.discriminatedUnion("type", [
  z.object({ ...identity, type: z.literal("event.create"), base_version: z.null(), data: createEventSchema }).strict(),
  z
    .object({ ...versioned, type: z.literal("event.update"), data: updateEventSchema.refine(changed, "empty_update") })
    .strict(),
  z.object({ ...versioned, type: z.literal("event.delete") }).strict(),
  z
    .object({
      ...versioned,
      type: z.literal("recurrence.stop"),
      data: z.object({ from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict(),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("exception.upsert"),
      base_version: baseVersion.nullable(),
      data: createExceptionSchema,
    })
    .strict(),
  z
    .object({
      ...versioned,
      type: z.literal("exception.delete"),
      data: z.object({ series_id: id, original_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict(),
    })
    .strict(),
  z
    .object({
      ...versioned,
      type: z.literal("source.update"),
      data: updateSourceSchema.strict().refine(changed, "empty_update"),
    })
    .strict(),
]);

export type AgendaSyncOperation = z.infer<typeof agendaSyncOperationSchema>;
export type AgendaLocalChange = {
  [K in AgendaSyncOperation["type"]]: Omit<Extract<AgendaSyncOperation, { type: K }>, "operation_id" | "base_version">;
}[AgendaSyncOperation["type"]];

export const agendaSyncPullSchema = z
  .object({
    after: z.number().int().nonnegative().safe().default(0),
    until: z.number().int().nonnegative().safe().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();

export type AgendaSyncPull = z.infer<typeof agendaSyncPullSchema>;
export type AgendaSourceDocument = Omit<Source, "items" | "type"> & { type: "calendar"; config_version: number };
export type AgendaExceptionDocument = {
  id: string;
  user_id: string;
  source_id: string;
  series_id: string;
  original_date: string;
  action: "cancel" | "modify";
  payload: Record<string, unknown>;
};
export type AgendaSyncDocument = { resource: AgendaSyncResource; id: string; source_id: string; version: number } & (
  | { resource: "source"; deleted: false; data: AgendaSourceDocument }
  | { resource: "event"; deleted: false; data: AgendaEvent }
  | { resource: "exception"; deleted: false; data: AgendaExceptionDocument }
  | { resource: AgendaSyncResource; deleted: true; data: null }
);
export type AgendaSyncPage = {
  documents: AgendaSyncDocument[];
  accessible_source_ids: string[];
  after: number;
  until: number;
  has_more: boolean;
};
export type AgendaSyncResult =
  | {
      status: "applied";
      operation_id: string;
      resource: AgendaSyncResource;
      id: string;
      version: number;
      config_version?: number;
      duplicate: boolean;
    }
  | { status: "conflict"; operation_id: string; current: AgendaSyncDocument | null };

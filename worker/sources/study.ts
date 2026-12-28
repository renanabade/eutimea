import { z } from "zod";
import type { Env } from "../env";
import { planDates } from "../../shared/planner";
import { sourceAccess } from "../lib/access";
import { prepareSourceItemCreateBatch, prepareSourceItemUpdate } from "./items";
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);
export const studySeriesSchema = z
  .object({
    source_id: z.string().uuid(),
    title: z.string().min(1).max(280),
    start: date,
    end: date,
    duration_minutes: z.number().int().min(1).max(1440),
    mode: z.enum(["once", "weekly", "everyN", "spaced"]),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    everyN: z.number().int().min(1).max(60).optional(),
    reviewOffsets: z.array(z.number().int().min(0).max(3660)).max(100).optional(),
    discipline: z.string().max(64).optional(),
  })
  .strict();
export const studyScheduleSchema = z
  .object({
    source_id: z.string().uuid(),
    items: z
      .array(
        z
          .object({
            title: z.string().min(1).max(280),
            date,
            duration_minutes: z.number().int().min(1).max(1440).optional(),
            discipline: z.string().max(64).optional(),
            notes: z.string().max(4000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const studyReplanSchema = z
  .object({
    source_id: z.string().uuid(),
    today: date,
    changes: z
      .array(z.object({ id: z.string().uuid(), version: z.number().int().nonnegative(), from: date, to: date }))
      .min(1)
      .max(100),
  })
  .strict();
async function receipt(env: Env, userId: string, id: string, input: unknown) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(input))));
  const hash = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const previous = await env.DB.prepare(
    "SELECT input_hash,result_json FROM study_operations WHERE user_id=?1 AND operation_id=?2",
  )
    .bind(userId, id)
    .first<{ input_hash: string; result_json: string }>();
  if (previous && previous.input_hash !== hash) throw new Error("idempotency_conflict");
  return { hash, previous: previous ? JSON.parse(previous.result_json) : null };
}
export async function createStudySeries(env: Env, userId: string, operationId: string, raw: unknown) {
  const input = studySeriesSchema.parse(raw),
    r = await receipt(env, userId, operationId, input);
  if (r.previous) return { ok: true, data: r.previous };
  const access = await sourceAccess(env.DB, input.source_id, userId);
  if (!access || access.type !== "planner") return { ok: false, error: "not_found" };
  const dates = planDates(input.start, { ...input, endDate: input.end });
  if (!dates.length || dates.length >= 500) return { ok: false, error: "split_period" };
  const items = dates.map((day, i) => ({
    title: input.title,
    kind: "task",
    payload: {
      date: day,
      duration_minutes: input.duration_minutes,
      series_id: operationId,
      discipline: input.discipline ?? "",
      ...(input.mode === "spaced" && i > 0
        ? {
            rev: { i, of: dates.length - 1 },
            review_offset: Math.round((Date.parse(day) - Date.parse(input.start)) / 86400000),
          }
        : {}),
    },
  }));
  const prepared = await prepareSourceItemCreateBatch(env, userId, input.source_id, items);
  if (!prepared.ok) return prepared;
  const result = { source_id: input.source_id, ids: prepared.effects.map((x) => x.id), dates, series_id: operationId };
  await env.DB.batch([
    ...prepared.statements,
    env.DB.prepare(
      "INSERT INTO study_operations(user_id,operation_id,input_hash,result_json) VALUES(?1,?2,?3,?4)",
    ).bind(userId, operationId, r.hash, JSON.stringify(result)),
  ]);
  return { ok: true, data: result };
}
export async function createStudySchedule(env: Env, userId: string, operationId: string, raw: unknown) {
  const input = studyScheduleSchema.parse(raw),
    r = await receipt(env, userId, operationId, input);
  if (r.previous) return { ok: true, data: r.previous };
  const access = await sourceAccess(env.DB, input.source_id, userId);
  if (!access || access.type !== "planner") return { ok: false, error: "not_found" };
  const prepared = await prepareSourceItemCreateBatch(
    env,
    userId,
    input.source_id,
    input.items.map((item) => ({
      title: item.title,
      kind: "task",
      payload: {
        date: item.date,
        ...(item.duration_minutes !== undefined ? { duration_minutes: item.duration_minutes } : {}),
        ...(item.discipline !== undefined ? { discipline: item.discipline } : {}),
        ...(item.notes !== undefined ? { notes: item.notes } : {}),
      },
    })),
  );
  if (!prepared.ok) return prepared;
  const result = {
    source_id: input.source_id,
    ids: prepared.effects.map((effect) => effect.id),
    dates: input.items.map((item) => item.date),
    schedule_id: operationId,
  };
  await env.DB.batch([
    ...prepared.statements,
    env.DB.prepare(
      "INSERT INTO study_operations(user_id,operation_id,input_hash,result_json) VALUES(?1,?2,?3,?4)",
    ).bind(userId, operationId, r.hash, JSON.stringify(result)),
  ]);
  return { ok: true, data: result };
}
export async function replanStudies(env: Env, userId: string, operationId: string, raw: unknown) {
  const input = studyReplanSchema.parse(raw),
    r = await receipt(env, userId, operationId, input);
  if (r.previous) return { ok: true, data: r.previous };
  const access = await sourceAccess(env.DB, input.source_id, userId);
  if (!access || access.type !== "planner") return { ok: false, error: "not_found" };
  if (new Set(input.changes.map((x) => x.id)).size !== input.changes.length)
    return { ok: false, error: "duplicate_item" };
  const statements: D1PreparedStatement[] = [],
    considered: string[] = [],
    skipped: string[] = [];
  for (const change of input.changes) {
    const current = await env.DB.prepare(
      "SELECT json_extract(payload_json,'$.date') date FROM source_items WHERE id=?1 AND source_id=?2",
    )
      .bind(change.id, input.source_id)
      .first<{ date: string }>();
    if (!current || current.date !== change.from || change.from < input.today || change.to < input.today) {
      skipped.push(change.id);
      continue;
    }
    const prepared = await prepareSourceItemUpdate(
      env,
      userId,
      input.source_id,
      change.id,
      { date: change.to },
      { requiredSourceType: "planner", pendingStudyVersion: change.version },
    );
    if (!prepared.ok) {
      skipped.push(change.id);
      continue;
    }
    considered.push(change.id);
    statements.push(...prepared.statements);
  }
  const result = { source_id: input.source_id, considered, skipped, verification_required: true };
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO study_operations(user_id,operation_id,input_hash,result_json) VALUES(?1,?2,?3,?4)",
    ).bind(userId, operationId, r.hash, JSON.stringify(result)),
    ...statements,
  ]);
  // A skipped concurrent completion is intentional. Consumers must read back the actual dates.
  return { ok: true, data: result };
}

import type { ProductMetricEvent } from "../../shared/productMetrics";
import type { Env } from "../env";
import { markInternalByDomain } from "./internalAccounts";

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Stores only an enumerated name, the day and a deduplication hash; never content, IP or user-agent. */
export async function recordProductMetric(
  db: D1Database,
  userId: string,
  event: ProductMetricEvent,
  occurrenceId?: string,
  now = new Date(),
): Promise<boolean> {
  const occurredOn = now.toISOString().slice(0, 10);
  const identity = event === "first_value" || event === "first_item_created" ? "ever" : (occurrenceId ?? occurredOn);
  const dedupeHash = await digest(`${event}\0${identity}`);
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO product_metric_events(user_id, event, dedupe_hash, occurred_on)
     SELECT id, ?2, ?3, ?4 FROM users WHERE id = ?1 AND product_metrics_enabled = 1`,
    )
    .bind(userId, event, dedupeHash, occurredOn)
    .run();
  return result.meta.changes === 1;
}

/**
 * App open (#74): last_seen_on keeps only the date (UTC), at most one write per day. It goes in the GET /me batch,
 * which every client calls on open; it changes a single row only on the first open of the day.
 */
export function dailyOpenStatement(db: D1Database, userId: string, now = new Date()): D1PreparedStatement {
  return db
    .prepare("UPDATE users SET last_seen_on=?2 WHERE id=?1 AND last_seen_on IS NOT ?2")
    .bind(userId, now.toISOString().slice(0, 10));
}

/**
 * The rest of the first open of the day: app_open (respects product_metrics_enabled and deduplicates per day) and
 * the internal domain check.
 */
export async function recordFirstOpenOfDay(env: Env, userId: string, now = new Date()): Promise<void> {
  await recordProductMetric(env.DB, userId, "app_open", undefined, now);
  await markInternalByDomain(env, userId);
}

export async function recordDailyOpen(env: Env, userId: string, now = new Date()): Promise<void> {
  const changed = await dailyOpenStatement(env.DB, userId, now).run();
  if (changed.meta.changes === 1) await recordFirstOpenOfDay(env, userId, now);
}

import type { ToggleCompletion } from "../../shared/schemas";
import { parseKey } from "../../shared/keys";
import { sourceAccess } from "../lib/access";
import { dbInstant, localDay, readAccountStreak, streakMarkStatements } from "../lib/accountStreak";
import { occurrenceDate } from "../../shared/accountStreak";
import { rhythmDayProgress } from "../../shared/rhythmStreak";
import { recordDuoWeeks } from "../lib/friendWeek";
import type { SourceType } from "../../shared/types";

type CompletionResult =
  { ok: true; data: ToggleCompletion } | { ok: false; error: "unknown_source" | "not_found" | "invalid_date" };

/**
 * The day of the Rhythm grid that can be checked: neither future nor before the account existed, in the account
 * time zone. Outside that the check is rejected (before, it turned into credit and XP for today).
 */
async function rhythmDateAllowed(
  db: D1Database,
  actorId: string,
  date: string,
  now: Date,
): Promise<{ allowed: boolean; today: string }> {
  const user = await db
    .prepare("SELECT time_zone, created_at FROM users WHERE id = ?1")
    .bind(actorId)
    .first<{ time_zone: string | null; created_at: string | null }>();
  const timeZone = user?.time_zone ?? null;
  const today = localDay(now, timeZone);
  const createdOn = user?.created_at ? localDay(dbInstant(user.created_at), timeZone) : null;
  return { allowed: date <= today && (!createdOn || date >= createdOn), today };
}

/**
 * Complete Rhythm day (+XP) recorded together with the check: all practices scheduled for the day checked records
 * the recognition; unchecking one from today removes it. It does not depend on someone opening the Rhythm screen
 * afterwards.
 */
async function syncRhythmDay(
  db: D1Database,
  actorId: string,
  sourceId: string,
  occurrenceKey: string,
  date: string,
  today: string,
): Promise<void> {
  const [itemsResult, marksResult] = await db.batch<unknown>([
    db
      .prepare("SELECT id, payload_json, kind, hidden, created_at FROM source_items WHERE source_id = ?1")
      .bind(sourceId),
    db
      .prepare("SELECT source_key FROM completion_log WHERE source_id = ?1 AND done = 1 AND scope_key = ?2")
      .bind(sourceId, occurrenceKey),
  ]);
  const user = await db
    .prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(actorId)
    .first<{ time_zone: string | null }>();
  const slots = (
    itemsResult!.results as {
      id: string;
      payload_json: string;
      kind: string | null;
      hidden: number;
      created_at: string;
    }[]
  )
    .filter((row) => row.hidden !== 1 && row.kind !== "anchor")
    .map((row) => {
      let dow: unknown;
      try {
        dow = (JSON.parse(row.payload_json) as { dow?: unknown }).dow;
      } catch {
        dow = undefined;
      }
      return { itemId: row.id, dow, since: localDay(dbInstant(row.created_at), user?.time_zone ?? null) };
    });
  const doneKeys = new Set((marksResult!.results as { source_key: string }[]).map((row) => row.source_key));
  const day = rhythmDayProgress(sourceId, slots, doneKeys, date, today);
  if (day.state === "complete") {
    await db
      .prepare(
        "INSERT OR IGNORE INTO rhythm_day_recognitions(user_id,source_id,local_date,recognized_at) VALUES (?1,?2,?3,?4)",
      )
      .bind(actorId, sourceId, date, new Date().toISOString())
      .run();
  } else if (date === today) {
    await db
      .prepare("DELETE FROM rhythm_day_recognitions WHERE user_id = ?1 AND source_id = ?2 AND local_date = ?3")
      .bind(actorId, sourceId, date)
      .run();
  }
}

/** One occurrence, shared by the UI and assistant. Membership grants access to
 * the common mark; user_id records who marked it, not who may undo it. */
export async function setCompletion(
  db: D1Database,
  actorId: string,
  input: ToggleCompletion,
  commit: (statements: D1PreparedStatement[]) => Promise<unknown> = (statements) => db.batch(statements),
): Promise<CompletionResult> {
  const { source_key, done } = input;
  let sourceId: string, occurrenceKey: string;
  try {
    ({ sourceId, occurrenceKey } = parseKey(source_key));
  } catch {
    return { ok: false, error: "unknown_source" };
  }
  const access = await sourceAccess(db, sourceId, actorId);
  if (!access) return { ok: false, error: "not_found" };
  const now = new Date();
  const rhythmDate = access.type === "rhythm" ? occurrenceDate(occurrenceKey) : null;
  let today: string | null = null;
  if (rhythmDate) {
    const check = await rhythmDateAllowed(db, actorId, rhythmDate, now);
    today = check.today;
    // Unchecking remains free: an old check outside the window can be undone.
    if (done && !check.allowed) return { ok: false, error: "invalid_date" };
  }
  /** After saving: the complete Rhythm day, missions and today's card already reflect the check. */
  const afterCommit = async () => {
    try {
      if (rhythmDate && today) await syncRhythmDay(db, actorId, sourceId, occurrenceKey, rhythmDate, today);
      await readAccountStreak(db, actorId, now, { reconcileToday: true });
    } catch (error) {
      console.error("streak_reconcile_failed", error instanceof Error ? error.message : "unknown");
    }
  };

  // The account streak credit goes in the same batch as the check (ARCHITECTURE §13).
  const streak = await streakMarkStatements(db, actorId, source_key, access.type as SourceType, done);
  if (!done) {
    await commit([
      db.prepare("DELETE FROM completion_log WHERE source_key = ?1 AND source_id = ?2").bind(source_key, sourceId),
      ...streak,
    ]);
    await afterCommit();
    return { ok: true, data: { source_key, done: false } };
  }

  const at = now.toISOString();
  const statements = [
    db
      .prepare(
        `INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)
     ON CONFLICT(source_key) DO UPDATE SET done = 1, user_id = ?2, completed_at = ?5, updated_at = ?5`,
      )
      .bind(source_key, actorId, sourceId, occurrenceKey, at),
    ...streak,
  ];
  // A book marked read leaves "continue reading" atomically. Other flags and
  // occurrence history are independent and remain untouched (CONTRACTS §2–6).
  if (access.type === "reading_list") {
    statements.push(db.prepare("DELETE FROM item_flags WHERE source_key = ?1 AND flag = 'highlight'").bind(source_key));
  }
  await commit(statements);
  await afterCommit();
  // Duo challenge: the check may have closed the fifth day with a friend. It never takes down the check.
  try {
    await recordDuoWeeks(db, actorId);
  } catch (error) {
    console.error("duo_week_failed", error instanceof Error ? error.message : "unknown");
  }
  return { ok: true, data: { source_key, done: true } };
}

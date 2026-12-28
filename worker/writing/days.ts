// worker/writing/days.ts: the Notebook writing day (migration 0114, ARCHITECTURE.md §13). Writing means touching
// the body of a page; renaming, moving and encrypting do not count. The credit is recorded AFTER the accepted
// write, and a failure in it never prevents saving the page.
import { localDay } from "../lib/accountStreak";

export function writesBody(data: { body?: string; body_enc?: string | null }): boolean {
  return (data.body !== undefined && data.body !== "") || (data.body_enc !== undefined && data.body_enc !== null);
}

export async function creditWritingDay(db: D1Database, writerId: string, now = new Date()): Promise<void> {
  try {
    const user = await db
      .prepare("SELECT time_zone FROM users WHERE id = ?1")
      .bind(writerId)
      .first<{ time_zone: string | null }>();
    await db
      .prepare("INSERT OR IGNORE INTO writing_days(user_id,local_date) VALUES (?1,?2)")
      .bind(writerId, localDay(now, user?.time_zone ?? null))
      .run();
  } catch (error) {
    console.warn("writing_day_credit_failed", error instanceof Error ? error.message : "unknown");
  }
}

// worker/today/priorities.ts: the domain operation for the day's priorities (shared/todayPriorities.ts). Identity
// always from the session; each key must point to a source the person has access to.
import { parseKey } from "../../shared/keys";
import type { TodayPriorities } from "../../shared/todayPriorities";
import { sourceAccess } from "../lib/access";

type Row = { keys_json: string; client_updated_at: number };
const toPriorities = (date: string, row: Row | null): TodayPriorities => ({
  date,
  keys: row ? (JSON.parse(row.keys_json) as string[]) : [],
  client_updated_at: row?.client_updated_at ?? 0,
});

export async function readTodayPriorities(db: D1Database, userId: string, date: string): Promise<TodayPriorities> {
  const row = await db
    .prepare("SELECT keys_json, client_updated_at FROM today_priorities WHERE user_id = ?1 AND local_date = ?2")
    .bind(userId, date)
    .first<Row>();
  return toPriorities(date, row);
}

export async function saveTodayPriorities(
  db: D1Database,
  userId: string,
  input: TodayPriorities,
): Promise<{ ok: true; data: TodayPriorities } | { ok: false; error: "not_found" }> {
  for (const key of input.keys) {
    let sourceId: string;
    try {
      ({ sourceId } = parseKey(key));
    } catch {
      return { ok: false, error: "not_found" };
    }
    if (!(await sourceAccess(db, sourceId, userId))) return { ok: false, error: "not_found" };
  }
  // The newest wins; an old choice that arrives later (offline queue) does not undo the new one.
  const row = await db
    .prepare(
      `INSERT INTO today_priorities(user_id, local_date, keys_json, client_updated_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id, local_date) DO UPDATE SET keys_json = excluded.keys_json,
       client_updated_at = excluded.client_updated_at, updated_at = datetime('now')
     WHERE excluded.client_updated_at > today_priorities.client_updated_at
     RETURNING keys_json, client_updated_at`,
    )
    .bind(userId, input.date, JSON.stringify(input.keys), input.client_updated_at)
    .first<Row>();
  return { ok: true, data: row ? toPriorities(input.date, row) : await readTodayPriorities(db, userId, input.date) };
}

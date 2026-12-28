// worker/lib/friendWeek.ts: the week among friends (ARCHITECTURE.md §13): the days that counted, each account's XP
// for the week and the recording of the pair challenge.
//
// Everything here reads what is already stored (streak_marks and the progression tables), so a friend's weekly XP
// is the real one even if they have not opened the app. The pair challenge is recorded when a completion comes in
// (setCompletion), never on a read.

import { fromIso, isoDate } from "../../shared/occurrence";
import { totalXp, type XpMark } from "../../shared/xp";
import { missionsXp } from "../../shared/missions";
import { CARD_REWARD_XP } from "../../shared/weeklyCard";
import { DUO_REWARD_XP, duoComplete, duoDays } from "../../shared/duoWeek";
import type { SourceType } from "../../shared/types";
import { localDay } from "./accountStreak";

/** The Monday of the week of a local day. */
export function mondayOfDay(day: string): string {
  const date = fromIso(day);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return isoDate(date);
}

function shift(day: string, amount: number): string {
  const date = fromIso(day);
  date.setDate(date.getDate() + amount);
  return isoDate(date);
}

/** From Monday up to `today`, inclusive. */
export function weekDaysUntil(today: string): string[] {
  const monday = mondayOfDay(today);
  return Array.from({ length: 7 }, (_, index) => shift(monday, index)).filter((day) => day <= today);
}

/**
 * Days that counted for each account: those with a planned completion (the streak rule in the tools that remained;
 * Reading left in the 2026-11 redesign).
 */
export async function creditedDays(
  db: D1Database,
  userIds: string[],
  since: string,
): Promise<Map<string, Set<string>>> {
  const days = new Map(userIds.map((id) => [id, new Set<string>()]));
  if (!userIds.length) return days;
  const rows = await db
    .prepare(
      "SELECT DISTINCT user_id, local_date FROM streak_marks WHERE planned = 1 AND local_date >= ?2 AND user_id IN (SELECT value FROM json_each(?1))",
    )
    .bind(JSON.stringify(userIds), since)
    .all<{ user_id: string; local_date: string }>();
  for (const row of rows.results) days.get(row.user_id)?.add(row.local_date);
  return days;
}

/**
 * XP each account earned in its own week (Monday up to its `today`), by the same rules as the total: completions,
 * days with the full Rhythm, missions, weekly card and pair challenge.
 */
export async function weekXpByUser(
  db: D1Database,
  accounts: { id: string; today: string }[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (!accounts.length) return result;
  const ids = JSON.stringify(accounts.map((account) => account.id));
  const since = accounts.map((account) => mondayOfDay(account.today)).sort()[0]!;
  const [marksResult, completeResult, missionsResult, cardsResult, duoResult] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT m.user_id, m.local_date, m.planned, m.source_key, s.type FROM streak_marks m
       LEFT JOIN sources s ON s.id = substr(m.source_key, 1, instr(m.source_key, '|') - 1)
       WHERE m.local_date >= ?2 AND m.user_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(ids, since),
    db
      .prepare(
        "SELECT user_id, local_date FROM rhythm_day_recognitions WHERE local_date >= ?2 AND user_id IN (SELECT value FROM json_each(?1))",
      )
      .bind(ids, since),
    db
      .prepare(
        `SELECT user_id, local_date, COUNT(*) AS n FROM daily_missions
       WHERE done_at IS NOT NULL AND local_date >= ?2 AND user_id IN (SELECT value FROM json_each(?1)) GROUP BY user_id, local_date`,
      )
      .bind(ids, since),
    db
      .prepare(
        "SELECT user_id, week_start FROM weekly_cards WHERE week_start >= ?2 AND user_id IN (SELECT value FROM json_each(?1))",
      )
      .bind(ids, since),
    db
      .prepare(
        "SELECT user_id, week_start FROM duo_weeks WHERE week_start >= ?2 AND user_id IN (SELECT value FROM json_each(?1))",
      )
      .bind(ids, since),
  ]);
  const marks = marksResult!.results as {
    user_id: string;
    local_date: string;
    planned: number;
    source_key: string;
    type: SourceType | null;
  }[];
  const complete = completeResult!.results as { user_id: string; local_date: string }[];
  const missions = missionsResult!.results as { user_id: string; local_date: string; n: number }[];
  const cards = cardsResult!.results as { user_id: string; week_start: string }[];
  const duos = duoResult!.results as { user_id: string; week_start: string }[];
  for (const account of accounts) {
    const monday = mondayOfDay(account.today);
    const mine = <T extends { user_id: string }>(rows: T[]) => rows.filter((row) => row.user_id === account.id);
    const inWeek = (day: string) => day >= monday && day <= account.today;
    const xpMarks: XpMark[] = mine(marks)
      .filter((row) => inWeek(row.local_date))
      .map((row) => ({
        localDate: row.local_date,
        planned: row.planned === 1,
        type: row.type,
        sourceKey: row.source_key,
      }));
    const completeDays = new Set(
      mine(complete)
        .filter((row) => inWeek(row.local_date))
        .map((row) => row.local_date),
    ).size;
    const doneByDay = new Map(
      mine(missions)
        .filter((row) => inWeek(row.local_date))
        .map((row) => [row.local_date, row.n]),
    );
    result.set(
      account.id,
      totalXp(xpMarks, completeDays) +
        missionsXp(doneByDay) +
        (mine(cards).some((row) => row.week_start === monday) ? CARD_REWARD_XP : 0) +
        (mine(duos).some((row) => row.week_start === monday) ? DUO_REWARD_XP : 0),
    );
  }
  return result;
}

/**
 * After a completion: if the account and a friend have already both counted the day on 5 days this week, records
 * the pair challenge for both (once per account and week). Whoever hides their progress is left out. Never brings
 * down the completion: the caller ignores the failure.
 */
export async function recordDuoWeeks(db: D1Database, userId: string, now = new Date()): Promise<void> {
  const rows = await db
    .prepare(
      `SELECT u.id, u.time_zone, u.friends_hidden, u.rhythm_progress_hidden, (u.id = ?1) AS me FROM users u
     WHERE u.id = ?1 OR u.id IN (SELECT CASE WHEN user_a = ?1 THEN user_b ELSE user_a END FROM friendships WHERE user_a = ?1 OR user_b = ?1)`,
    )
    .bind(userId)
    .all<{
      id: string;
      time_zone: string | null;
      friends_hidden: number;
      rhythm_progress_hidden: number;
      me: number;
    }>();
  const visible = rows.results.filter((row) => row.friends_hidden !== 1 && row.rhythm_progress_hidden !== 1);
  const me = visible.find((row) => row.me === 1);
  const friends = visible.filter((row) => row.me !== 1);
  if (!me || !friends.length) return;
  const myToday = localDay(now, me.time_zone);
  const week = weekDaysUntil(myToday);
  const days = await creditedDays(db, [me.id, ...friends.map((friend) => friend.id)], week[0]!);
  const writes: D1PreparedStatement[] = [];
  const insert = "INSERT OR IGNORE INTO duo_weeks(user_id, week_start, completed_on) VALUES (?1, ?2, ?3)";
  for (const friend of friends) {
    if (!duoComplete(duoDays(days.get(me.id)!, days.get(friend.id)!, week))) continue;
    const friendToday = localDay(now, friend.time_zone);
    writes.push(
      db.prepare(insert).bind(me.id, week[0]!, myToday),
      db.prepare(insert).bind(friend.id, mondayOfDay(friendToday), friendToday),
    );
  }
  if (writes.length) await db.batch(writes);
}

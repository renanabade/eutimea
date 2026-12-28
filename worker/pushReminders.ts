// Daily reminder by web push (#73). Runs in the 10-minute cron: whoever has their time within the window that just
// passed, in the account's time zone and on one of the habit's days, gets ONE notification per day.
import type { Env } from "./env";
import { instantToZonedWall } from "../shared/zonedTime";
import { isValidTimeZone } from "../shared/region";
import { pushToUser, webPushConfigured } from "./lib/webPush";
import { recordProductMetric } from "./lib/productMetrics";

const WINDOW_MINUTES = 10;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Does this day's reminder fall within the window (now - 10 min, now]? */
export function reminderDue(
  input: { remind_at: string; dow: number[]; last_sent_day: string | null },
  now: Date,
  timeZone: string,
): string | null {
  const wall = instantToZonedWall(now, timeZone);
  const weekday = new Date(`${wall.date}T12:00:00Z`).getUTCDay();
  if (input.dow.length && !input.dow.includes(weekday)) return null;
  if (input.last_sent_day === wall.date) return null;
  const at = minutes(input.remind_at),
    current = minutes(wall.time);
  return at <= current && current - at < WINDOW_MINUTES ? wall.date : null;
}

export async function runPushReminders(env: Env, now = new Date()): Promise<number> {
  if (!webPushConfigured(env)) return 0;
  const rows = (
    await env.DB.prepare(
      `SELECT r.user_id, r.remind_at, r.dow_json, r.last_sent_day, u.time_zone
       FROM push_daily_reminders r JOIN users u ON u.id = r.user_id
      WHERE EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = r.user_id)`,
    ).all<{
      user_id: string;
      remind_at: string;
      dow_json: string;
      last_sent_day: string | null;
      time_zone: string | null;
    }>()
  ).results;
  let sent = 0;
  for (const row of rows) {
    const timeZone = row.time_zone && isValidTimeZone(row.time_zone) ? row.time_zone : "America/Sao_Paulo";
    let dow: number[] = [];
    try {
      const parsed = JSON.parse(row.dow_json);
      if (Array.isArray(parsed)) dow = parsed.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6);
    } catch {
      /* every day */
    }
    const day = reminderDue({ remind_at: row.remind_at, dow, last_sent_day: row.last_sent_day }, now, timeZone);
    if (!day) continue;
    // Marks the day before sending: two overlapping runs never send two notifications.
    const claimed = await env.DB.prepare(
      "UPDATE push_daily_reminders SET last_sent_day=?2 WHERE user_id=?1 AND (last_sent_day IS NULL OR last_sent_day<>?2)",
    )
      .bind(row.user_id, day)
      .run();
    if (claimed.meta.changes !== 1) continue;
    if (await pushToUser(env, row.user_id, now)) {
      sent++;
      await recordProductMetric(env.DB, row.user_id, "reminder_delivery", `push:${day}`, now).catch(() => {});
    }
  }
  return sent;
}

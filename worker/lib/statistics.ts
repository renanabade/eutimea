import type { Env } from "../env";
import {
  addDays,
  calculateStatistics,
  localDay,
  statisticsPreview,
  STATISTICS_HISTORY_DAYS,
  type CompletionState,
  type RhythmEvent,
  type RhythmSourceEvent,
  type SourceArea,
  type StatisticsHabit,
  type StatisticsHistory,
  type StatisticsPeriod,
  type StatisticsResponse,
} from "../../shared/statistics";
import { isValidTimeZone } from "../../shared/region";
import { accountWeekStart } from "../../shared/weekStart";
import { statisticsPreviewRange } from "../../shared/premium/limits";
import { decryptName, decryptTitle } from "./sourceCrypto";
import {
  insightInputFromRows,
  periodFromPayload,
  routineInsights,
  type InsightPeriod,
  type RoutineInsightsResponse,
} from "../../shared/routineInsights";

interface CoverageRow {
  started_at: string;
}
interface UserRow {
  time_zone: string | null;
  week_start: number | null;
  locale: string | null;
  region: string | null;
}
interface EncRow {
  id: string;
  user_id: string;
  title: string;
  title_enc: string | null;
  enc: number;
}
interface HabitRow extends EncRow {
  hidden: number;
  source_hidden: number;
  archived_at: string | null;
}
interface AreaRow {
  source_id: string;
  id: string;
  user_id: string;
  name: string;
  name_enc: string | null;
  enc: number;
}

async function userClock(env: Env, userId: string, now: Date) {
  const user = await env.DB.prepare("SELECT time_zone,week_start,locale,region FROM users WHERE id=?1")
    .bind(userId)
    .first<UserRow>();
  const timeZone = user?.time_zone && isValidTimeZone(user.time_zone) ? user.time_zone : "UTC";
  // The Statistics week starts on the same day as the Calendar and the Rhythm (Settings).
  return { timeZone, weekStart: accountWeekStart(user), today: localDay(now.toISOString(), timeZone) };
}

function completionsOf(env: Env, userId: string) {
  // Completions made BY this account (including in shared sources); all time.
  return env.DB.prepare(
    "SELECT source_key,source_id,source_type,scope_key,completed_at,active FROM statistics_completion_state WHERE user_id=?1 AND active=1",
  )
    .bind(userId)
    .all<CompletionState>();
}

/**
 * `preview`: account without Premium. Only the current week is requested, and the response is the rolling window of
 * the last 7 days; another period or a date before the window is the limit (`preview_limit`).
 */
export async function personalStatistics(
  env: Env,
  userId: string,
  period: StatisticsPeriod,
  anchor: string,
  now = new Date(),
  preview = false,
): Promise<StatisticsResponse> {
  const { timeZone, weekStart, today } = await userClock(env, userId, now);
  if (anchor > today || anchor < addDays(today, -STATISTICS_HISTORY_DAYS)) throw new Error("period_out_of_range");
  const range = preview ? statisticsPreviewRange(today) : undefined;
  if (range && (period !== "week" || anchor < range.start)) throw new Error("preview_limit");
  const eventsUntil = `${addDays(today > anchor ? today : anchor, 2)}T00:00:00.000Z`;
  const [coverage, itemEvents, sourceEvents, completions, titles, retainedTitles, sources, areas] = await Promise.all([
    env.DB.prepare("SELECT started_at FROM statistics_coverage WHERE user_id=?1").bind(userId).first<CoverageRow>(),
    env.DB.prepare(
      "SELECT id,source_id,item_id,dow_json,active,recorded_at FROM statistics_rhythm_item_events WHERE user_id=?1 AND recorded_at<=?2 ORDER BY recorded_at,id",
    )
      .bind(userId, eventsUntil)
      .all<RhythmEvent>(),
    env.DB.prepare(
      "SELECT id,source_id,active,recorded_at FROM statistics_rhythm_source_events WHERE user_id=?1 AND recorded_at<=?2 ORDER BY recorded_at,id",
    )
      .bind(userId, eventsUntil)
      .all<RhythmSourceEvent>(),
    completionsOf(env, userId),
    env.DB.prepare(
      "SELECT i.id,i.user_id,i.title,i.title_enc,i.enc,i.hidden,s.hidden AS source_hidden,s.archived_at FROM source_items i JOIN sources s ON s.id=i.source_id WHERE i.user_id=?1 AND s.type='rhythm'",
    )
      .bind(userId)
      .all<HabitRow>(),
    env.DB.prepare("SELECT id,user_id,title,title_enc,enc FROM statistics_rhythm_item_names WHERE user_id=?1")
      .bind(userId)
      .all<EncRow>(),
    // Sources in which the account checked something: its own or shared with it. The title is decrypted with the
    // source OWNER's key, as in the rest of the app.
    env.DB.prepare(
      `SELECT s.id,s.user_id,s.title,s.title_enc,s.enc FROM sources s
      WHERE s.id IN (SELECT DISTINCT source_id FROM statistics_completion_state WHERE user_id=?1 AND active=1)
        AND (s.user_id=?1 OR EXISTS(SELECT 1 FROM source_members m WHERE m.source_id=s.id AND m.user_id=?1))`,
    )
      .bind(userId)
      .all<EncRow>(),
    // Areas always belong to the account itself: the current Area of each source.
    env.DB.prepare(
      "SELECT sc.source_id,c.id,c.user_id,c.name,c.name_enc,c.enc FROM source_categories sc JOIN categories c ON c.id=sc.category_id WHERE c.user_id=?1",
    )
      .bind(userId)
      .all<AreaRow>(),
  ]);
  if (!coverage) throw new Error("statistics_coverage_missing");
  const titleMap = new Map<string, string>();
  const habitStatuses = new Map<string, NonNullable<StatisticsHabit["status"]>>();
  // Retained fields keep the source_items AAD and account key they were written with.
  for (const item of retainedTitles.results) {
    titleMap.set(item.id, await decryptTitle(env.DB, env, "source_items", item));
    habitStatuses.set(item.id, "removed");
  }
  for (const item of titles.results) {
    titleMap.set(item.id, await decryptTitle(env.DB, env, "source_items", item));
    habitStatuses.set(item.id, item.hidden || item.source_hidden || item.archived_at ? "paused" : "active");
  }
  const sourceTitles = new Map<string, string>();
  for (const source of sources.results) sourceTitles.set(source.id, await decryptTitle(env.DB, env, "sources", source));
  const areaNames = new Map<string, string>();
  const sourceAreas: SourceArea[] = [];
  for (const row of areas.results) {
    if (!areaNames.has(row.id))
      areaNames.set(
        row.id,
        await decryptName(env.DB, env, "categories", {
          id: row.id,
          user_id: row.user_id,
          title: row.name,
          title_enc: row.name_enc,
          enc: row.enc,
        }),
      );
    sourceAreas.push({ source_id: row.source_id, category_id: row.id, name: areaNames.get(row.id)! });
  }
  const result = calculateStatistics({
    period,
    anchor: range ? today : anchor,
    today,
    timeZone,
    weekStart,
    coverageStartedAt: coverage.started_at,
    itemEvents: itemEvents.results,
    sourceEvents: sourceEvents.results,
    completions: completions.results,
    titles: titleMap,
    habitStatuses,
    sourceTitles,
    areas: sourceAreas,
    range,
    since: range?.start,
  });
  if (!range) return result;
  // No comparison with anything before the window; the all-time totals are already for everyone (the usual
  // preview).
  const empty = {
    day_count: 0,
    planned: null,
    performed: 0,
    performed_planned: 0,
    completions: 0,
    tasks: 0,
    active_days: 0,
  };
  return {
    ...result,
    previous: empty,
    history: statisticsPreview({ today, timeZone, completions: completions.results }),
    preview: true,
  };
}

/** The account's own totals, without detail: counting happens for everyone; seeing the detail is Premium. */
export async function personalStatisticsPreview(
  env: Env,
  userId: string,
  now = new Date(),
): Promise<StatisticsHistory> {
  const { timeZone, today } = await userClock(env, userId, now);
  const completions = await completionsOf(env, userId);
  return statisticsPreview({ today, timeZone, completions: completions.results });
}

interface InsightItemRow extends EncRow {
  payload_json: string | null;
}

/**
 * Routine patterns (shared/routineInsights.ts). `premium = false`: only the best period, over 7 days, and the rest
 * only as metadata. The days come from the calendar history, in the account's time zone.
 */
export async function personalInsights(
  env: Env,
  userId: string,
  premium: boolean,
  now = new Date(),
): Promise<RoutineInsightsResponse> {
  const { timeZone, today } = await userClock(env, userId, now);
  const eventsUntil = `${addDays(today, 2)}T00:00:00.000Z`;
  const [coverage, itemEvents, sourceEvents, completions, items, covers] = await Promise.all([
    env.DB.prepare("SELECT started_at FROM statistics_coverage WHERE user_id=?1").bind(userId).first<CoverageRow>(),
    env.DB.prepare(
      "SELECT id,source_id,item_id,dow_json,active,recorded_at FROM statistics_rhythm_item_events WHERE user_id=?1 AND recorded_at<=?2 ORDER BY recorded_at,id",
    )
      .bind(userId, eventsUntil)
      .all<RhythmEvent>(),
    env.DB.prepare(
      "SELECT id,source_id,active,recorded_at FROM statistics_rhythm_source_events WHERE user_id=?1 AND recorded_at<=?2 ORDER BY recorded_at,id",
    )
      .bind(userId, eventsUntil)
      .all<RhythmSourceEvent>(),
    env.DB.prepare(
      "SELECT source_key,source_id,source_type,scope_key,completed_at,active FROM statistics_completion_state WHERE user_id=?1 AND active=1 AND source_type='rhythm'",
    )
      .bind(userId)
      .all<CompletionState>(),
    env.DB.prepare(
      "SELECT i.id,i.user_id,i.title,i.title_enc,i.enc,i.payload_json FROM source_items i JOIN sources s ON s.id=i.source_id WHERE i.user_id=?1 AND s.type='rhythm'",
    )
      .bind(userId)
      .all<InsightItemRow>(),
    env.DB.prepare("SELECT local_date FROM streak_covers WHERE user_id=?1 AND local_date>=?2 AND local_date<=?3")
      .bind(userId, addDays(today, -60), today)
      .all<{ local_date: string }>(),
  ]);
  const periods = new Map<string, InsightPeriod | null>();
  for (const item of items.results) periods.set(item.id, periodFromPayload(item.payload_json));
  const input = insightInputFromRows({
    today,
    timeZone,
    coverageStartedAt: coverage?.started_at ?? now.toISOString(),
    itemEvents: itemEvents.results,
    sourceEvents: sourceEvents.results,
    completions: completions.results,
    pausedDays: covers.results.map((row) => row.local_date),
    periods,
    premium,
  });
  // The title is only decrypted when the card is going to show the most consistent practice (none with a period).
  const titles = new Map<string, string>();
  if ([...periods.values()].every((period) => period === null)) {
    for (const item of items.results) titles.set(item.id, await decryptTitle(env.DB, env, "source_items", item));
  }
  return routineInsights({ ...input, titles });
}

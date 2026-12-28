// worker/lib/accountStreak.ts: the account streak in D1. The rule lives in shared/accountStreak.ts; here are the
// credit written together with the completion (setCompletion), the history rebuild and the read. The local day is
// always that of the ACCOUNT's time zone, read on the server.

import { chunk } from "../../shared/chunk";
import { parseKey } from "../../shared/keys";
import { isValidTimeZone } from "../../shared/region";
import { instantToZonedWall } from "../../shared/zonedTime";
import { fromIso, isoDate } from "../../shared/occurrence";
import {
  PAUSE_MAX_DAYS,
  PAUSE_WINDOW_DAYS,
  ACCOUNT_STREAK_WINDOW_DAYS,
  FREEZE_CAP_FREE,
  FREEZE_CAP_PREMIUM,
  computeAccountStreak,
  creditDay,
  markCredit,
  programmedFromHistory,
  type AccountStreak,
  type PracticeHistory,
  type ScheduleEvent,
} from "../../shared/accountStreak";
import type { SourceType } from "../../shared/types";
import { hasPlan } from "./entitlements";
import { FREEZE_PRICE_XP, levelProgress, totalXp, type LevelProgress, type XpMark } from "../../shared/xp";
import { MISSION_EARLY_HOUR, missionProgress, missionsXp, pickMissions, type MissionKind } from "../../shared/missions";
import { hitsDow } from "../../shared/engines";
import { CARD_DAYS, CARD_REWARD_XP, cardComplete, cardDays } from "../../shared/weeklyCard";
import { DUO_REWARD_XP } from "../../shared/duoWeek";
import {
  PREMIUM_DAYS_REWARD_ENABLED,
  REWARD_FREEZES,
  cardsToNextReward,
  premiumRewardUntil,
  rewardCooldownUntil,
  rewardDue,
} from "../../shared/premiumReward";
import { PLAN_KEY } from "./entitlements";
import { XP_MILESTONE, newMilestones, nextMilestone } from "../../shared/accountMilestones";

/**
 * SQLite's `datetime('now')` writes "YYYY-MM-DD HH:MM:SS" in UTC without a time zone mark, which JS would read as
 * local time. Some rows came from the app in ISO with Z. Accepts both forms.
 */
export function dbInstant(value: string): Date {
  return new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

/** The account's local day. A missing or corrupted time zone falls back to UTC. */
export function localDay(instant: Date, timeZone: string | null): string {
  if (timeZone && isValidTimeZone(timeZone)) {
    try {
      return instantToZonedWall(instant, timeZone).date;
    } catch {
      /* falls back to UTC below */
    }
  }
  return instant.toISOString().slice(0, 10);
}

const INSERT_MARK = "INSERT OR IGNORE INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,?4)";

/** A completion's credit statements, to go into the SAME batch as completion_log. */
export async function streakMarkStatements(
  db: D1Database,
  actorId: string,
  sourceKey: string,
  sourceType: SourceType,
  done: boolean,
  now = new Date(),
): Promise<D1PreparedStatement[]> {
  const { sourceId, occurrenceKey, itemKey } = parseKey(sourceKey);
  const [userResult, itemResult] = await db.batch<unknown>([
    db.prepare("SELECT time_zone FROM users WHERE id = ?1").bind(actorId),
    db.prepare("SELECT created_at FROM source_items WHERE id = ?1 AND source_id = ?2").bind(itemKey, sourceId),
  ]);
  const timeZone = (userResult!.results[0] as { time_zone: string | null } | undefined)?.time_zone ?? null;
  const today = localDay(now, timeZone);
  // Unchecking removes the credit only from a still open day; what a closed day earned stays. Only the credit of
  // whoever unchecks: in a shared source, what another account earned is theirs.
  if (!done)
    return [
      db
        .prepare("DELETE FROM streak_marks WHERE user_id = ?1 AND source_key = ?2 AND local_date >= ?3")
        .bind(actorId, sourceKey, today),
    ];

  const creditOn = creditDay(sourceType, occurrenceKey, today);
  if (!creditOn) return [];
  const createdAt = (itemResult!.results[0] as { created_at: string } | undefined)?.created_at;
  const credit = markCredit({
    sourceType,
    itemKey,
    itemCreatedOn: createdAt ? localDay(dbInstant(createdAt), timeZone) : null,
    creditOn,
  });
  if (!credit) return [];
  return [db.prepare(INSERT_MARK).bind(actorId, sourceKey, creditOn, credit === "planned" ? 1 : 0)];
}

/**
 * Rebuilds the credits from the completions that already exist, once per account. Uses the day each completion
 * arrived as the "completion day"; a deleted item counts as planned.
 */
async function backfill(db: D1Database, userId: string, timeZone: string | null): Promise<void> {
  const [marksResult, itemsResult] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT c.source_key, c.completed_at, s.type FROM completion_log c JOIN sources s ON s.id = c.source_id
       WHERE c.user_id = ?1 AND c.done = 1 AND c.completed_at IS NOT NULL`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT si.id, si.created_at FROM source_items si
       WHERE si.source_id IN (SELECT DISTINCT source_id FROM completion_log WHERE user_id = ?1 AND done = 1)`,
      )
      .bind(userId),
  ]);
  const created = new Map(
    (itemsResult!.results as { id: string; created_at: string }[]).map((row) => [
      row.id,
      localDay(dbInstant(row.created_at), timeZone),
    ]),
  );
  const statements: D1PreparedStatement[] = [];
  for (const row of marksResult!.results as { source_key: string; completed_at: string; type: SourceType }[]) {
    let parsed;
    try {
      parsed = parseKey(row.source_key);
    } catch {
      continue;
    }
    const creditOn = creditDay(row.type, parsed.occurrenceKey, localDay(dbInstant(row.completed_at), timeZone));
    if (!creditOn) continue;
    const credit = markCredit({
      sourceType: row.type,
      itemKey: parsed.itemKey,
      itemCreatedOn: created.get(parsed.itemKey) ?? null,
      creditOn,
    });
    if (credit)
      statements.push(db.prepare(INSERT_MARK).bind(userId, row.source_key, creditOn, credit === "planned" ? 1 : 0));
  }
  for (const part of chunk(statements, 50)) await db.batch(part);
  await db
    .prepare(
      `INSERT INTO account_streak_state(user_id,backfilled_at) VALUES (?1, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET backfilled_at = COALESCE(backfilled_at, excluded.backfilled_at)`,
    )
    .bind(userId)
    .run();
}

export interface AccountStreakResponse extends AccountStreak {
  today: string;
  progressHidden: boolean;
  celebrationsHidden: boolean;
  /** What gave planned credit today, by source type: a lit flame always has an explanation. */
  todayCounts: Partial<Record<SourceType | "reading", number>>;
  /** Days with the whole Rhythm checked, summed across the account's Rhythm sources. */
  completeDays: number;
  /** XP and level (shared/xp.ts); `levelUpToday` when the level went up today. */
  level: LevelProgress & { levelUpToday: boolean };
  /** Today's three missions (shared/missions.ts), with progress. */
  missions: { kind: MissionKind; target: number; progress: number; done: boolean }[];
  /** Weekly card (shared/weeklyCard.ts). */
  card: { days: number; target: number; complete: boolean };
  /** Streak milestones (shared/accountMilestones.ts): earned, the one announced today and the next. */
  milestones: { achieved: number[]; today: number | null; next: number | null };
  /** XP earned in the current week (Monday to Sunday): the number on the friends scoreboard. */
  weekXp: number;
  /** Days on which the account counted the day, consecutive or not (within the streak window). */
  creditedDays: number;
  /**
   * Planned pause: paused days from today on, how much of the limit has been used and whether the account can
   * pause.
   */
  pause: { days: string[]; used: number; limit: number; allowed: boolean };
  /** XP balance: the total minus what has been exchanged. It is what buys a freeze. */
  xpBalance: number;
  /** Today's exchange has already been done (one per day). */
  freezeBoughtToday: boolean;
  /** Who nudged today (display names; null = no name). */
  nudgedBy: (string | null)[];
  /** Reward for consistency (shared/premiumReward.ts). */
  reward: {
    cardsToNext: number;
    cooldownUntil: string | null;
    premiumUntil: string | null;
    grantedToday: "premium_days" | "freezes" | null;
    isPremium: boolean;
  };
}

function parseDow(payload: string): unknown {
  try {
    return (JSON.parse(payload) as { dow?: unknown }).dow;
  } catch {
    return undefined;
  }
}

/** `json_extract(payload, '$.dow')` stores a list as JSON text and a number as a number. */
function eventDow(value: unknown): unknown {
  if (typeof value === "string" && value.startsWith("[")) {
    try {
      return JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return value;
}

type ItemEventRow = { source_id: string; item_id: string; dow_json: unknown; active: number; recorded_at: string };
type SourceEventRow = { source_id: string; active: number; recorded_at: string };

/** Each practice (existing or deleted) with the history of its own schedule, in local days. */
function rhythmHistory(
  items: {
    id: string;
    source_id: string;
    payload_json: string;
    created_at: string;
    hidden: number;
    kind: string | null;
  }[],
  events: ItemEventRow[],
  timeZone: string | null,
): PracticeHistory[] {
  const byItem = new Map<string, { sourceId: string; events: ScheduleEvent[] }>();
  for (const event of events) {
    const entry = byItem.get(event.item_id) ?? { sourceId: event.source_id, events: [] };
    entry.events.push({
      day: localDay(dbInstant(event.recorded_at), timeZone),
      active: event.active === 1,
      dow: eventDow(event.dow_json),
    });
    byItem.set(event.item_id, entry);
  }
  const practices: PracticeHistory[] = [];
  const present = new Set<string>();
  for (const item of items) {
    present.add(item.id);
    if (item.kind === "anchor") continue; // an anchor is a fixed reference, never a practice
    practices.push({
      sourceId: item.source_id,
      since: localDay(dbInstant(item.created_at), timeZone),
      deletedOn: null,
      events: byItem.get(item.id)?.events ?? [],
      current: { active: item.hidden !== 1, dow: parseDow(item.payload_json) },
    });
  }
  // Deleted practice: still counts on the days it existed. An item that was never active (an anchor or hidden all
  // along) does not count as a practice.
  for (const [itemId, entry] of byItem) {
    if (present.has(itemId) || !entry.events.some((event) => event.active)) continue;
    practices.push({
      sourceId: entry.sourceId,
      since: entry.events[0]!.day,
      deletedOn: entry.events.at(-1)!.day,
      events: entry.events,
      current: null,
    });
  }
  return practices;
}

function rhythmSourceHistory(
  items: { source_id: string; source_hidden: number; archived_at: string | null }[],
  events: SourceEventRow[],
  timeZone: string | null,
): Map<string, { events: ScheduleEvent[]; current: boolean | null }> {
  const sources = new Map<string, { events: ScheduleEvent[]; current: boolean | null }>();
  for (const item of items)
    sources.set(item.source_id, { events: [], current: item.source_hidden === 0 && item.archived_at === null });
  for (const event of events) {
    const entry = sources.get(event.source_id) ?? { events: [], current: null };
    entry.events.push({ day: localDay(dbInstant(event.recorded_at), timeZone), active: event.active === 1 });
    sources.set(event.source_id, entry);
  }
  return sources;
}

export interface ReadAccountStreakOptions {
  /**
   * Called by setCompletion after checking/unchecking: what stopped being valid TODAY (a mission, a weekly card
   * completed today) is rolled back. Without this, checking and unchecking would earn XP.
   */
  reconcileToday?: boolean;
}

export async function readAccountStreak(
  db: D1Database,
  userId: string,
  now = new Date(),
  options: ReadAccountStreakOptions = {},
): Promise<AccountStreakResponse> {
  const [userResult, stateResult] = await db.batch<unknown>([
    db
      .prepare(
        "SELECT time_zone, created_at, rhythm_progress_hidden, rhythm_celebrations_hidden FROM users WHERE id = ?1",
      )
      .bind(userId),
    db.prepare("SELECT backfilled_at, processed_through FROM account_streak_state WHERE user_id = ?1").bind(userId),
  ]);
  const user = userResult!.results[0] as
    | {
        time_zone: string | null;
        created_at: string | null;
        rhythm_progress_hidden: number;
        rhythm_celebrations_hidden: number;
      }
    | undefined;
  const state = stateResult!.results[0] as
    { backfilled_at: string | null; processed_through: string | null } | undefined;
  const timeZone = user?.time_zone ?? null;
  if (!state?.backfilled_at) await backfill(db, userId, timeZone);

  const today = localDay(now, timeZone);
  const start = fromIso(today);
  start.setDate(start.getDate() - (ACCOUNT_STREAK_WINDOW_DAYS - 1));
  const yesterdayDate = fromIso(today);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = isoDate(yesterdayDate);
  const [
    daysResult,
    slotsResult,
    bridgedResult,
    readingResult,
    financeResult,
    cardsResult,
    rewardsResult,
    writingResult,
    spendsResult,
    coversResult,
    itemEventsResult,
    sourceEventsResult,
  ] = await db.batch<unknown>([
    db
      .prepare("SELECT DISTINCT local_date FROM streak_marks WHERE user_id = ?1 AND planned = 1 AND local_date >= ?2")
      .bind(userId, isoDate(start)),
    // Rhythm practices from the account's own sources, with their current state. Anchor, hidden item and hidden
    // source do not schedule the day; the past comes from the schedule history (below).
    db
      .prepare(
        `SELECT si.id, si.source_id, si.payload_json, si.created_at, si.hidden, si.kind, s.hidden AS source_hidden, s.archived_at
       FROM source_items si JOIN sources s ON s.id = si.source_id
       WHERE s.user_id = ?1 AND s.type = 'rhythm'`,
      )
      .bind(userId),
    db.prepare("SELECT local_date, kind FROM streak_freezes WHERE user_id = ?1").bind(userId),
    // Reading is a habit: a day with logged reading (new Reading or the previous one) counts for the streak and XP.
    // One row per book and day.
    db
      .prepare(
        `SELECT local_date, track_id FROM reading_days WHERE user_id = ?1
       UNION SELECT local_date, track_id FROM reading_daily_entries WHERE user_id = ?1`,
      )
      .bind(userId),
    // Finance is organization: the day something was entered gives XP but does not sustain the streak.
    db.prepare("SELECT created_at FROM finance_transactions WHERE user_id = ?1").bind(userId),
    db.prepare("SELECT week_start, completed_on FROM weekly_cards WHERE user_id = ?1").bind(userId),
    db
      .prepare("SELECT granted_on, kind, until_on FROM premium_rewards WHERE user_id = ?1 ORDER BY granted_on")
      .bind(userId),
    // Notebook: the day the person wrote gives XP but does not sustain the streak (migration 0114).
    db.prepare("SELECT local_date FROM writing_days WHERE user_id = ?1").bind(userId),
    // XP-for-freeze exchanges: each one adds a stored freeze from the day of the exchange.
    db.prepare("SELECT kind, amount, local_date FROM xp_spends WHERE user_id = ?1").bind(userId),
    // Planned pause and support rescue: days the streak crosses without requiring a completion.
    db.prepare("SELECT local_date, kind FROM streak_covers WHERE user_id = ?1").bind(userId),
    // Rhythm schedule history (recorded by trigger since 0081): editing or pausing today does not rewrite days that
    // have passed.
    db
      .prepare(
        "SELECT source_id, item_id, dow_json, active, recorded_at FROM statistics_rhythm_item_events WHERE user_id = ?1 ORDER BY recorded_at, id",
      )
      .bind(userId),
    db
      .prepare(
        "SELECT source_id, active, recorded_at FROM statistics_rhythm_source_events WHERE user_id = ?1 ORDER BY recorded_at, id",
      )
      .bind(userId),
  ]);
  const covers = coversResult!.results as { local_date: string; kind: "pause" | "support" }[];
  const covered = new Set(covers.map((row) => row.local_date));
  const spends = spendsResult!.results as { kind: "freeze"; amount: number; local_date: string }[];
  const writingDays = new Set((writingResult!.results as { local_date: string }[]).map((row) => row.local_date));
  const cards = cardsResult!.results as { week_start: string; completed_on: string }[];
  const rewards = rewardsResult!.results as {
    granted_on: string;
    kind: "premium_days" | "freezes";
    until_on: string | null;
  }[];
  const readingRows = readingResult!.results as { local_date: string; track_id: string }[];
  const readingDays = new Set(readingRows.map((row) => row.local_date));
  const financeDays = new Set(
    (financeResult!.results as { created_at: string }[]).map((row) => localDay(dbInstant(row.created_at), timeZone)),
  );
  const credited = new Set([
    ...(daysResult!.results as { local_date: string }[]).map((row) => row.local_date),
    ...readingDays,
  ]);
  const itemRows = slotsResult!.results as {
    id: string;
    source_id: string;
    payload_json: string;
    created_at: string;
    hidden: number;
    kind: string | null;
    source_hidden: number;
    archived_at: string | null;
  }[];
  const practices = rhythmHistory(itemRows, itemEventsResult!.results as ItemEventRow[], timeZone);
  const sourceHistory = rhythmSourceHistory(itemRows, sourceEventsResult!.results as SourceEventRow[], timeZone);
  // Practices active now (mission of the day): the same rule as before.
  const slots = itemRows
    .filter((row) => row.source_hidden === 0 && row.archived_at === null && row.hidden !== 1 && row.kind !== "anchor")
    .map((row) => ({ dow: parseDow(row.payload_json), since: localDay(dbInstant(row.created_at), timeZone) }));
  const bridged = new Map(
    (bridgedResult!.results as { local_date: string; kind: "freeze" | "repair" }[]).map((row) => [
      row.local_date,
      row.kind,
    ]),
  );
  const freezeCap = (await hasPlan(db, userId)) ? FREEZE_CAP_PREMIUM : FREEZE_CAP_FREE;
  // processed_through is fixed on the first read and does not move: freeze and recovery apply only to days after
  // it, and the rest is recalculated the same way on each read (what was already stored stays).
  const programmedDay = programmedFromHistory(practices, sourceHistory);
  const streak = computeAccountStreak({
    credited,
    programmed: (day) => !covered.has(day) && programmedDay(day),
    today,
    bridged,
    processedThrough: state?.processed_through ?? null,
    freezeCap,
    bonusFreezes: [
      ...cards.map((card) => card.completed_on),
      ...rewards
        .filter((reward) => reward.kind === "freezes")
        .flatMap((reward) => Array.from({ length: REWARD_FREEZES }, () => reward.granted_on)),
    ],
    boughtFreezes: spends.filter((spend) => spend.kind === "freeze").map((spend) => spend.local_date),
  });

  // Snapshot for friends: the number and the last day that counted (up to today).
  const lastCreditOn =
    [...credited]
      .filter((day) => day <= today)
      .sort()
      .at(-1) ?? null;
  const insertBridge = "INSERT OR IGNORE INTO streak_freezes(user_id,local_date,kind) VALUES (?1,?2,?3)";
  const results = await db.batch<{ best: number }>([
    ...streak.newFreezes.map((day) => db.prepare(insertBridge).bind(userId, day, "freeze")),
    ...streak.newRepairs.map((day) => db.prepare(insertBridge).bind(userId, day, "repair")),
    db
      .prepare(
        `INSERT INTO account_streak_state(user_id,best,processed_through,current_streak,last_credit_on,updated_at) VALUES (?1,?2,?3,?4,?5,datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET best = MAX(best, excluded.best),
         processed_through = COALESCE(processed_through, excluded.processed_through),
         current_streak = excluded.current_streak, last_credit_on = excluded.last_credit_on, updated_at = excluded.updated_at`,
      )
      .bind(userId, streak.best, yesterday, streak.current, lastCreditOn),
    db.prepare("SELECT best FROM account_streak_state WHERE user_id = ?1").bind(userId),
  ]);
  const savedBest = results.at(-1)?.results[0]?.best ?? 0;
  // Milestones: earned once and stored. Those of the current streak are announced today.
  const milestoneRows = (
    await db
      .prepare("SELECT days, announced_on FROM account_milestones WHERE user_id = ?1")
      .bind(userId)
      .all<{ days: number; announced_on: string | null }>()
  ).results;
  const gained = newMilestones(
    streak.current,
    Math.max(streak.best, savedBest),
    new Set(milestoneRows.map((row) => row.days)),
  );
  if (gained.length) {
    await db.batch(
      gained.map((gain) =>
        db
          .prepare(
            "INSERT OR IGNORE INTO account_milestones(user_id,days,achieved_on,announced_on) VALUES (?1,?2,?3,?4)",
          )
          .bind(userId, gain.days, today, gain.announce ? today : null),
      ),
    );
    milestoneRows.push(...gained.map((gain) => ({ days: gain.days, announced_on: gain.announce ? today : null })));
  }
  const milestoneToday = milestoneRows
    .filter((row) => row.announced_on === today)
    .reduce<number | null>((top, row) => Math.max(top ?? 0, row.days), null);
  const [countsResult, completeResult, marksResult] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT s.type, COUNT(*) AS n FROM streak_marks m JOIN sources s ON s.id = substr(m.source_key, 1, instr(m.source_key, '|') - 1)
       WHERE m.user_id = ?1 AND m.local_date = ?2 AND m.planned = 1 GROUP BY s.type`,
      )
      .bind(userId, today),
    db.prepare("SELECT COUNT(*) AS n FROM rhythm_day_recognitions WHERE user_id = ?1").bind(userId),
    db
      .prepare(
        `SELECT m.local_date, m.planned, m.source_key, s.type FROM streak_marks m
       LEFT JOIN sources s ON s.id = substr(m.source_key, 1, instr(m.source_key, '|') - 1)
       WHERE m.user_id = ?1`,
      )
      .bind(userId),
  ]);
  const todayCounts: Partial<Record<SourceType | "reading", number>> = Object.fromEntries(
    (countsResult!.results as { type: SourceType; n: number }[]).map((row) => [row.type, row.n]),
  );
  const readToday = readingRows.filter((row) => row.local_date === today).length;
  if (readToday) todayCounts.reading = readToday;
  const completeDays = (completeResult!.results[0] as { n: number } | undefined)?.n ?? 0;
  const marks: XpMark[] = (
    marksResult!.results as { local_date: string; planned: number; source_key: string; type: SourceType | null }[]
  ).map((row) => ({
    localDate: row.local_date,
    planned: row.planned === 1,
    type: row.type,
    sourceKey: row.source_key,
  }));
  let xp = totalXp(marks, completeDays, {
    readingDays: readingDays.size,
    financeDays: financeDays.size,
    writingDays: writingDays.size,
  });

  // Daily missions: stored on the day's first read, completed when progress reaches the goal.
  const [earlyResult, completeTodayResult, typesResult, missionsResult, doneResult, duoResult] =
    await db.batch<unknown>([
      db
        .prepare("SELECT created_at FROM streak_marks WHERE user_id = ?1 AND local_date = ?2 AND planned = 1")
        .bind(userId, today),
      db
        .prepare("SELECT COUNT(*) AS n FROM rhythm_day_recognitions WHERE user_id = ?1 AND local_date = ?2")
        .bind(userId, today),
      db
        .prepare("SELECT DISTINCT type FROM sources WHERE user_id = ?1 AND archived_at IS NULL AND hidden = 0")
        .bind(userId),
      db
        .prepare(
          "SELECT slot, kind, target, done_at FROM daily_missions WHERE user_id = ?1 AND local_date = ?2 ORDER BY slot",
        )
        .bind(userId, today),
      db
        .prepare(
          "SELECT local_date, COUNT(*) AS n FROM daily_missions WHERE user_id = ?1 AND done_at IS NOT NULL GROUP BY local_date",
        )
        .bind(userId),
      // Completed duo challenges (stored in worker/routes/friends.ts): each week yields XP.
      db.prepare("SELECT week_start FROM duo_weeks WHERE user_id = ?1").bind(userId),
    ]);
  const duoWeeks = (duoResult!.results as { week_start: string }[]).map((row) => row.week_start);
  const types = new Set((typesResult!.results as { type: SourceType }[]).map((row) => row.type));
  const todayDow = fromIso(today).getDay();
  const rhythmToday = slots.filter(
    (slot) => (!slot.since || slot.since <= today) && hitsDow(slot.dow, todayDow),
  ).length;
  let missionRows = missionsResult!.results as {
    slot: number;
    kind: MissionKind;
    target: number;
    done_at: string | null;
  }[];
  const writes: D1PreparedStatement[] = [];
  if (!missionRows.length) {
    missionRows = pickMissions(userId, today, {
      rhythmToday,
      hasTasks: types.has("tasks"),
      // Reading and Workout left the interface in the redesign (shared/retiredTools.ts): a mission the person has
      // nowhere to fulfill does not enter the draw, even with the old source in the database.
      hasReading: false,
      hasWorkout: false,
    }).map((mission, slot) => ({ slot, kind: mission.kind, target: mission.target, done_at: null }));
    for (const row of missionRows) {
      writes.push(
        db
          .prepare("INSERT OR IGNORE INTO daily_missions(user_id,local_date,slot,kind,target) VALUES (?1,?2,?3,?4,?5)")
          .bind(userId, today, row.slot, row.kind, row.target),
      );
    }
  }
  const completeToday = ((completeTodayResult!.results[0] as { n: number } | undefined)?.n ?? 0) > 0;
  const progressInput = {
    xpToday: totalXp(
      marks.filter((mark) => mark.localDate === today),
      completeToday ? 1 : 0,
      {
        readingDays: readToday ? 1 : 0,
        financeDays: financeDays.has(today) ? 1 : 0,
        writingDays: writingDays.has(today) ? 1 : 0,
      },
    ),
    rhythmDoneToday: todayCounts.rhythm ?? 0,
    rhythmCompleteToday: completeToday,
    tasksDoneToday: todayCounts.tasks ?? 0,
    readToday: readToday > 0,
    workoutToday: (todayCounts.workout ?? 0) > 0,
    earlyToday: (earlyResult!.results as { created_at: string }[]).some((row) => {
      if (!timeZone || !isValidTimeZone(timeZone)) return dbInstant(row.created_at).getUTCHours() < MISSION_EARLY_HOUR;
      return Number(instantToZonedWall(dbInstant(row.created_at), timeZone).time.slice(0, 2)) < MISSION_EARLY_HOUR;
    }),
  };
  const doneByDay = new Map(
    (doneResult!.results as { local_date: string; n: number }[]).map((row) => [row.local_date, row.n]),
  );
  const missions = missionRows.map((row) => {
    const progress = missionProgress(row.kind, progressInput);
    if (options.reconcileToday && row.done_at !== null && progress < row.target) {
      writes.push(
        db
          .prepare("UPDATE daily_missions SET done_at = NULL WHERE user_id = ?1 AND local_date = ?2 AND slot = ?3")
          .bind(userId, today, row.slot),
      );
      doneByDay.set(today, Math.max(0, (doneByDay.get(today) ?? 1) - 1));
      return { kind: row.kind, target: row.target, progress: Math.min(progress, row.target), done: false };
    }
    const done = row.done_at !== null || progress >= row.target;
    if (done && row.done_at === null) {
      writes.push(
        db
          .prepare(
            "UPDATE daily_missions SET done_at = datetime('now') WHERE user_id = ?1 AND local_date = ?2 AND slot = ?3 AND done_at IS NULL",
          )
          .bind(userId, today, row.slot),
      );
      doneByDay.set(today, (doneByDay.get(today) ?? 0) + 1);
    }
    return { kind: row.kind, target: row.target, progress: Math.min(progress, row.target), done };
  });
  // Weekly card: 5 days with 2+ missions; completes once a week and is stored.
  const monday = fromIso(today);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const weekStart = isoDate(monday);
  const weekDays = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(monday);
    day.setDate(day.getDate() + index);
    return isoDate(day);
  });
  let thisWeek = cards.find((card) => card.week_start === weekStart);
  const cardProgress = Math.min(CARD_DAYS, cardDays(doneByDay, weekDays));
  // The card that TODAY completed and, with today's state, no longer completes: it is reverted.
  if (options.reconcileToday && thisWeek && thisWeek.completed_on === today && !cardComplete(cardProgress)) {
    writes.push(
      db
        .prepare("DELETE FROM weekly_cards WHERE user_id = ?1 AND week_start = ?2 AND completed_on = ?3")
        .bind(userId, weekStart, today),
    );
    cards.splice(cards.indexOf(thisWeek), 1);
    thisWeek = undefined;
  }
  let cardsDone = cards.length;
  if (!thisWeek && cardComplete(cardProgress)) {
    writes.push(
      db
        .prepare("INSERT OR IGNORE INTO weekly_cards(user_id,week_start,completed_on) VALUES (?1,?2,?3)")
        .bind(userId, weekStart, today),
    );
    cardsDone += 1;
  }
  // Reward for consistency: every 4 cards, 7 days of Premium (Free) or 2 freezes.
  const rewardState = {
    cards: cardsDone,
    rewards: rewards.length,
    lastRewardOn: rewards.at(-1)?.granted_on ?? null,
    today,
  };
  if (rewardDue(rewardState)) {
    // With Premium days turned off, the reward is freezes for everyone.
    const premium = !PREMIUM_DAYS_REWARD_ENABLED || freezeCap === FREEZE_CAP_PREMIUM;
    const until = premium ? null : premiumRewardUntil(today);
    writes.push(
      db
        .prepare(
          "INSERT INTO premium_rewards(id,user_id,granted_on,kind,cards_total,until_on) VALUES (?1,?2,?3,?4,?5,?6)",
        )
        .bind(crypto.randomUUID(), userId, today, premium ? "freezes" : "premium_days", cardsDone, until),
    );
    if (!premium) {
      // Access is an entitlements row with an expiry. It only occupies an expired row; a later subscription
      // converts the row to 'billing' (worker/lib/billing.ts) and Pix adds to the end.
      writes.push(
        db
          .prepare(
            `INSERT INTO entitlements (id, user_id, key, source, expires_at) VALUES (?1, ?2, ?3, 'reward', datetime(?4, '+1 day'))
         ON CONFLICT(user_id, key) DO UPDATE SET source = 'reward', expires_at = excluded.expires_at
         WHERE entitlements.expires_at IS NOT NULL AND entitlements.expires_at <= datetime('now')`,
          )
          .bind(crypto.randomUUID(), userId, PLAN_KEY, until),
      );
    }
    rewards.push({ granted_on: today, kind: premium ? "freezes" : "premium_days", until_on: until });
  }
  const nudgedBy = streak.todayCredited
    ? []
    : (
        await db
          .prepare(
            "SELECT u.display_name FROM friend_nudges n JOIN users u ON u.id = n.from_user WHERE n.to_user = ?1 AND n.local_date = ?2 ORDER BY n.created_at",
          )
          .bind(userId, today)
          .all<{ display_name: string | null }>()
      ).results.map((row) => row.display_name);
  const inWeek = (day: string) => day >= weekStart && day <= today;
  const countIn = (days: ReadonlySet<string>) => [...days].filter(inWeek).length;
  const completeWeek = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM rhythm_day_recognitions WHERE user_id = ?1 AND local_date >= ?2 AND local_date <= ?3",
    )
    .bind(userId, weekStart, today)
    .first<{ n: number }>();
  // The week's XP uses the same rules as the total, only with what fell from Monday to today.
  const weekXp =
    totalXp(
      marks.filter((mark) => inWeek(mark.localDate)),
      completeWeek?.n ?? 0,
      { readingDays: countIn(readingDays), financeDays: countIn(financeDays), writingDays: countIn(writingDays) },
    ) +
    missionsXp(new Map([...doneByDay].filter(([day]) => inWeek(day)))) +
    (thisWeek || cardComplete(cardProgress) ? CARD_REWARD_XP : 0) +
    (duoWeeks.includes(weekStart) ? DUO_REWARD_XP : 0);
  if (writes.length) await db.batch(writes);
  xp +=
    missionsXp(doneByDay) +
    cardsDone * CARD_REWARD_XP +
    milestoneRows.length * XP_MILESTONE +
    duoWeeks.length * DUO_REWARD_XP;
  const lastPremium = [...rewards].reverse().find((reward) => reward.kind === "premium_days");
  const after = { cards: cardsDone, rewards: rewards.length, lastRewardOn: rewards.at(-1)?.granted_on ?? null, today };
  const reward = {
    cardsToNext: cardsToNextReward(after),
    cooldownUntil: rewardCooldownUntil(after),
    premiumUntil: lastPremium?.until_on && lastPremium.until_on >= today ? lastPremium.until_on : null,
    grantedToday: rewards.at(-1)?.granted_on === today ? rewards.at(-1)!.kind : null,
    // For the screen, "premium" here only means: the next gift is freezes.
    isPremium: !PREMIUM_DAYS_REWARD_ENABLED || freezeCap === FREEZE_CAP_PREMIUM,
  };
  const card = {
    days: thisWeek ? CARD_DAYS : cardProgress,
    target: CARD_DAYS,
    complete: !!thisWeek || cardComplete(cardProgress),
  };

  const computedLevel = levelProgress(xp).level;
  // The level never drops. The first calculation (level NULL) stores without announcing a level-up.
  const savedLevel = await db
    .prepare(
      `UPDATE account_streak_state SET
       level = CASE WHEN level IS NULL OR ?2 > level THEN ?2 ELSE level END,
       level_up_on = CASE WHEN level IS NOT NULL AND ?2 > level THEN ?3 ELSE level_up_on END,
       week_xp = ?4, week_xp_start = ?5
     WHERE user_id = ?1 RETURNING level, level_up_on`,
    )
    .bind(userId, computedLevel, today, weekXp, weekStart)
    .first<{ level: number; level_up_on: string | null }>();
  const level = {
    ...levelProgress(xp, savedLevel?.level ?? computedLevel),
    levelUpToday: savedLevel?.level_up_on === today,
  };
  // In the drawn week, a day before the account existed is rest, never "did not count".
  const createdOn = user?.created_at ? localDay(dbInstant(user.created_at), timeZone) : null;
  const week = createdOn
    ? streak.week.map((day) =>
        day.date < createdOn && day.state === "missed" ? { ...day, state: "rest" as const } : day,
      )
    : streak.week;
  return {
    ...streak,
    week,
    today,
    best: Math.max(streak.best, savedBest),
    todayCounts,
    completeDays,
    level,
    missions,
    card,
    reward,
    weekXp,
    creditedDays: [...credited].filter((day) => day <= today).length,
    pause: {
      days: covers
        .filter((row) => row.kind === "pause" && row.local_date >= today)
        .map((row) => row.local_date)
        .sort(),
      used: covers.filter((row) => row.kind === "pause" && row.local_date >= shiftIso(today, -(PAUSE_WINDOW_DAYS - 1)))
        .length,
      limit: PAUSE_MAX_DAYS,
      allowed: freezeCap === FREEZE_CAP_PREMIUM,
    },
    xpBalance: Math.max(0, xp - spends.reduce((sum, spend) => sum + spend.amount, 0)),
    freezeBoughtToday: spends.some((spend) => spend.kind === "freeze" && spend.local_date === today),
    nudgedBy,
    milestones: {
      achieved: milestoneRows.map((row) => row.days).sort((a, b) => a - b),
      today: milestoneToday,
      next: nextMilestone(streak.current),
    },
    progressHidden: user?.rhythm_progress_hidden === 1,
    celebrationsHidden: user?.rhythm_celebrations_hidden === 1,
  };
}

export type BuyFreezeResult =
  { ok: true; streak: AccountStreakResponse } | { ok: false; error: "freezes_full" | "xp_short" | "already_today" };

/**
 * Exchanges XP balance for a freeze (ARCHITECTURE §13): only below the stored limit, with enough balance and once a
 * day. Nothing is sold: the balance comes only from what the person did.
 */
const shiftIso = (day: string, by: number) => {
  const date = fromIso(day);
  date.setDate(date.getDate() + by);
  return isoDate(date);
};

export type PauseResult =
  { ok: true; streak: AccountStreakResponse } | { ok: false; error: "premium_required" | "invalid" | "pause_limit" };

/**
 * Planned pause: from `start` (today or later), for `days` days. Premium only, within the window limit. Paused days
 * stop requiring completions; checking on them still counts.
 */
export async function pauseStreak(
  db: D1Database,
  userId: string,
  start: unknown,
  days: unknown,
  now = new Date(),
): Promise<PauseResult> {
  const before = await readAccountStreak(db, userId, now);
  if (!before.pause.allowed) return { ok: false, error: "premium_required" };
  const user = await db
    .prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  const today = localDay(now, user?.time_zone ?? null);
  if (
    typeof start !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(start) ||
    typeof days !== "number" ||
    !Number.isInteger(days)
  )
    return { ok: false, error: "invalid" };
  if (start < today || start > shiftIso(today, 60) || days < 1 || days > PAUSE_MAX_DAYS)
    return { ok: false, error: "invalid" };
  const wanted = Array.from({ length: days }, (_, index) => shiftIso(start, index)).filter(
    (day) => !before.pause.days.includes(day),
  );
  if (before.pause.used + wanted.length > PAUSE_MAX_DAYS) return { ok: false, error: "pause_limit" };
  if (wanted.length)
    await db.batch(
      wanted.map((day) =>
        db
          .prepare("INSERT OR IGNORE INTO streak_covers(user_id,local_date,kind) VALUES (?1,?2,'pause')")
          .bind(userId, day),
      ),
    );
  return { ok: true, streak: await readAccountStreak(db, userId, now) };
}

/** Ends the pause: deletes the paused days from today on. Past ones stay stored. */
export async function endPause(db: D1Database, userId: string, now = new Date()): Promise<AccountStreakResponse> {
  const user = await db
    .prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  await db
    .prepare("DELETE FROM streak_covers WHERE user_id = ?1 AND kind = 'pause' AND local_date >= ?2")
    .bind(userId, localDay(now, user?.time_zone ?? null))
    .run();
  return readAccountStreak(db, userId, now);
}

export async function buyFreeze(db: D1Database, userId: string, now = new Date()): Promise<BuyFreezeResult> {
  const before = await readAccountStreak(db, userId, now);
  if (before.freezeBoughtToday) return { ok: false, error: "already_today" };
  if (before.freezesAvailable >= before.freezeCap) return { ok: false, error: "freezes_full" };
  if (before.xpBalance < FREEZE_PRICE_XP) return { ok: false, error: "xp_short" };
  const user = await db
    .prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  const written = await db
    .prepare("INSERT OR IGNORE INTO xp_spends(id,user_id,kind,amount,local_date) VALUES (?1,?2,'freeze',?3,?4)")
    .bind(crypto.randomUUID(), userId, FREEZE_PRICE_XP, localDay(now, user?.time_zone ?? null))
    .run();
  if (!written.meta.changes) return { ok: false, error: "already_today" };
  return { ok: true, streak: await readAccountStreak(db, userId, now) };
}

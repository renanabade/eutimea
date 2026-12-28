// worker/routes/completion.ts: the heart: ONE row per canonical key (CONTRACTS §1–2).
//
// Checking from Today, from the calendar or from the source page ALL lands here and writes the same source_key to
// completion_log. NARROW mutation (CONTRACTS §10): one row at a time.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { toggleCompletionSchema, setFlagSchema } from "../../shared/schemas";
import { parseKey } from "../../shared/keys";
import { chunk } from "../../shared/chunk";
import { computeRhythmProgress, rhythmDayProgress, RHYTHM_STREAK_WINDOW_DAYS } from "../../shared/rhythmStreak";
import { fromIso, isoDate, mondayOf } from "../../shared/occurrence";
import { sourceAccess, sharedSourceIds } from "../lib/access";
import { decryptTitle } from "../lib/sourceCrypto";
import { setCompletion } from "../sources/completion";
import {
  dbInstant as instanteDoBanco,
  localDay as diaLocal,
  buyFreeze,
  endPause,
  pauseStreak,
  readAccountStreak,
  type AccountStreakResponse,
} from "../lib/accountStreak";
import { FREEZE_PRICE_XP } from "../../shared/xp";
import { hasFeature } from "../lib/entitlements";
import { FREE_HISTORY_DAYS, historyWindowStart } from "../../shared/premium/limits";
import type { AppBindings } from "../env";

export const completionRoutes = new Hono<AppBindings>();

/** HTTP preserves its existing validation and status codes; the operation is shared with chat. */
completionRoutes.post("/toggle", zValidator("json", toggleCompletionSchema), async (c) => {
  const result = await setCompletion(c.env.DB, c.var.userId, c.req.valid("json"));
  if (!result.ok)
    return c.json(
      { error: result.error },
      result.error === "unknown_source" ? 422 : result.error === "invalid_date" ? 400 : 404,
    );
  return c.json(result.data);
});

/**
 * THE ACCOUNT STREAK (ARCHITECTURE §13): credits written by setCompletion, rebuilt from history on first read. Only
 * the session account; today by the account's time zone.
 */
function accountStreakJson(streak: AccountStreakResponse) {
  return {
    current: streak.current,
    best: streak.best,
    today: streak.today,
    today_credited: streak.todayCredited,
    week: streak.week,
    yesterday: streak.yesterday,
    progress_hidden: streak.progressHidden,
    celebrations_hidden: streak.celebrationsHidden,
    freezes: { available: streak.freezesAvailable, cap: streak.freezeCap },
    recovery: streak.recovery,
    today_counts: streak.todayCounts,
    complete_days: streak.completeDays,
    level: {
      level: streak.level.level,
      xp: streak.level.xp,
      into: streak.level.into,
      span: streak.level.span,
      up_today: streak.level.levelUpToday,
    },
    missions: streak.missions,
    card: streak.card,
    week_xp: streak.weekXp,
    nudged_by: streak.nudgedBy,
    milestones: streak.milestones,
    reward: {
      cards_to_next: streak.reward.cardsToNext,
      cooldown_until: streak.reward.cooldownUntil,
      premium_until: streak.reward.premiumUntil,
      granted_today: streak.reward.grantedToday,
      is_premium: streak.reward.isPremium,
    },
    credited_days: streak.creditedDays,
    xp_balance: streak.xpBalance,
    freeze: { price: FREEZE_PRICE_XP, bought_today: streak.freezeBoughtToday },
    pause: streak.pause,
  };
}

completionRoutes.get("/account-streak", async (c) => {
  const userId = c.var.userId;
  const expected = c.req.header("X-Eutimea-Account");
  if (expected !== undefined && expected !== userId) return c.json({ error: "account_mismatch" }, 409);
  return c.json(accountStreakJson(await readAccountStreak(c.env.DB, userId)));
});

/** Trades XP balance for a freeze: one per day, below the limit and with balance. */
completionRoutes.post("/account-streak/freeze", async (c) => {
  const result = await buyFreeze(c.env.DB, c.var.userId);
  if (!result.ok) return c.json({ error: result.error }, 409);
  return c.json(accountStreakJson(result.streak));
});

/** Planned streak pause (Premium): starts on `start` and lasts `days` days. */
completionRoutes.post("/account-streak/pause", async (c) => {
  const body = await c.req
    .json<{ start?: unknown; days?: unknown }>()
    .catch(() => ({}) as { start?: unknown; days?: unknown });
  const result = await pauseStreak(c.env.DB, c.var.userId, body.start, body.days);
  if (!result.ok)
    return c.json(
      { error: result.error },
      result.error === "premium_required" ? 403 : result.error === "invalid" ? 400 : 409,
    );
  return c.json(accountStreakJson(result.streak));
});

completionRoutes.delete("/account-streak/pause", async (c) =>
  c.json(accountStreakJson(await endPause(c.env.DB, c.var.userId))),
);

/**
 * RHYTHM PROGRESS starts from completion_log and keeps acknowledgments in its own record. The rhythm `source_key`
 * is `${sourceId}|week-<monday>-dow-<n>|${itemId}`, meaning the local date when the completion was made is already
 * stored in the key, and the past is rebuilt from it.
 *
 *  The server says which day is TODAY, by `users.time_zone`, never the client's clock, which would make the same
 *  account answer differently in two tabs. The full rule (neutral day, today still open, new item that does not
 *  charge the past) lives in shared/rhythmStreak.ts.
 */
completionRoutes.get("/rhythm-streak", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.query("source_id") ?? "";
  if (!sourceId) return c.json({ error: "unknown_source" }, 422);

  // §9: without access to the source, not_found: another account's streak does not leak, not even as a count.
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  if (access.type !== "rhythm") return c.json({ error: "not_a_rhythm" }, 422);

  // Queries grouped in batches (#90 B6): each `batch` is one D1 round trip.
  const [userResult, itensResult] = await c.env.DB.batch<unknown>([
    c.env.DB.prepare(
      "SELECT time_zone,rhythm_progress_hidden,rhythm_celebrations_hidden FROM users WHERE id = ?1",
    ).bind(userId),
    c.env.DB.prepare("SELECT id, payload_json, kind, hidden, created_at FROM source_items WHERE source_id = ?1").bind(
      sourceId,
    ),
  ]);
  const user = (userResult!.results[0] ?? null) as {
    time_zone: string | null;
    rhythm_progress_hidden: number;
    rhythm_celebrations_hidden: number;
  } | null;
  const itens = {
    results: itensResult!.results as {
      id: string;
      payload_json: string;
      kind: string | null;
      hidden: number;
      created_at: string;
    }[],
  };
  const hoje = diaLocal(new Date(), user?.time_zone ?? null);

  const slots = itens.results
    // an anchor is a fixed reference, never becomes a checkbox: the engine ignores it and so does the streak
    .filter((r) => r.hidden !== 1 && r.kind !== "anchor")
    .map((r) => {
      let dow: unknown;
      try {
        dow = (JSON.parse(r.payload_json) as { dow?: unknown }).dow;
      } catch {
        dow = undefined;
      }
      // the item cannot be charged on days when it did not exist yet
      return { itemId: r.id, dow, since: diaLocal(instanteDoBanco(r.created_at), user?.time_zone ?? null) };
    });

  // Range by scope_key instead of scanning the whole source: the key starts with the week's MONDAY in fixed width,
  // so string comparison is a real range (and uses the 0014 index).
  const inicioJanela = fromIso(hoje);
  inicioJanela.setDate(inicioJanela.getDate() - (RHYTHM_STREAK_WINDOW_DAYS - 1));
  const piso = `week-${mondayOf(inicioJanela)}`;
  // The already acknowledged days are read from the start of the window, together with the completions; the filter
  // by `consideredSince` is done here. Missing one would only repeat an INSERT OR IGNORE.
  const [marcasResult, existingResult] = await c.env.DB.batch<unknown>([
    c.env.DB.prepare(
      "SELECT source_key FROM completion_log WHERE source_id = ?1 AND done = 1 AND scope_key >= ?2",
    ).bind(sourceId, piso),
    c.env.DB.prepare(
      "SELECT local_date FROM rhythm_day_recognitions WHERE user_id=?1 AND source_id=?2 AND local_date>=?3",
    ).bind(userId, sourceId, mondayOf(inicioJanela)),
  ]);
  const marcas = { results: marcasResult!.results as { source_key: string }[] };

  const doneKeys = new Set(marcas.results.map((r) => r.source_key));
  const progress = computeRhythmProgress({ sourceId, slots, doneKeys, today: hoje });
  const recognizedAt = new Date().toISOString();
  const existingDates = new Set(
    (existingResult!.results as { local_date: string }[])
      .filter((row) => row.local_date >= progress.consideredSince)
      .map((row) => row.local_date),
  );
  // Only closed days: today's is written (and removed) together with the completion, in setCompletion. Writing it
  // here raced with unchecking and left +20 XP behind.
  const completedDates = progress.days
    .filter((day) => day.state === "complete" && day.date < hoje && !existingDates.has(day.date))
    .map((day) => day.date);
  const recognize = (date: string) =>
    c.env.DB.prepare(
      "INSERT OR IGNORE INTO rhythm_day_recognitions(user_id,source_id,local_date,recognized_at) VALUES (?1,?2,?3,?4)",
    ).bind(userId, sourceId, date, recognizedAt);
  const lotes = chunk(completedDates, 50);
  for (const dates of lotes.slice(0, -1)) await c.env.DB.batch(dates.map(recognize));
  const thresholds = [7, 30, 100];
  const total = "(SELECT COUNT(*) FROM rhythm_day_recognitions WHERE user_id=?1 AND source_id=?2)";
  // Last batch: acknowledgments, state, count and milestones in the same round trip; the batch is sequential, so
  // the count and milestones already see the days inserted above.
  const finais = await c.env.DB.batch<unknown>([
    ...(lotes.at(-1) ?? []).map(recognize),
    c.env.DB.prepare(
      `INSERT INTO rhythm_progress_state(user_id,source_id,considered_since,best_streak,updated_at)
       VALUES (?1,?2,?3,?4,?5)
       ON CONFLICT(user_id,source_id) DO UPDATE SET
         considered_since=MIN(considered_since,excluded.considered_since),
         best_streak=MAX(best_streak,excluded.best_streak),updated_at=excluded.updated_at`,
    ).bind(userId, sourceId, progress.consideredSince, progress.best, recognizedAt),
    ...thresholds.map((days) =>
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO rhythm_milestones(user_id,source_id,days,achieved_at) SELECT ?1,?2,?3,?4 WHERE ${total}>=?3`,
      ).bind(userId, sourceId, days, recognizedAt),
    ),
    c.env.DB.prepare(`SELECT ${total} AS total`).bind(userId, sourceId),
    c.env.DB.prepare(
      "SELECT days,achieved_at FROM rhythm_milestones WHERE user_id=?1 AND source_id=?2 ORDER BY days",
    ).bind(userId, sourceId),
    c.env.DB.prepare(
      "SELECT considered_since,best_streak FROM rhythm_progress_state WHERE user_id=?1 AND source_id=?2",
    ).bind(userId, sourceId),
  ]);
  const tail = finais.slice(-(thresholds.length + 4)); // state, milestones, count, recorded milestones, saved state
  const milestoneResults = tail.slice(1, 1 + thresholds.length);
  const count = (tail[1 + thresholds.length]!.results[0] ?? null) as { total: number } | null;
  const newlyAchieved = thresholds.filter((_, index) => (milestoneResults[index]?.meta.changes ?? 0) > 0);
  const milestones = { results: tail[2 + thresholds.length]!.results as { days: number; achieved_at: string }[] };
  const saved = (tail[3 + thresholds.length]!.results[0] ?? null) as {
    considered_since: string;
    best_streak: number;
  } | null;
  const monday = fromIso(mondayOf(fromIso(hoje)));
  const week = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(monday);
    day.setDate(day.getDate() + index);
    return rhythmDayProgress(sourceId, slots, doneKeys, isoDate(day), hoje);
  });

  return c.json({
    current: progress.current,
    best: Math.max(progress.best, saved?.best_streak ?? 0),
    today: progress.today,
    week,
    recognized_days: count?.total ?? 0,
    milestones: milestones.results,
    new_milestones: newlyAchieved,
    considered_since: saved?.considered_since ?? progress.consideredSince,
    progress_hidden: user?.rhythm_progress_hidden === 1,
    celebrations_hidden: user?.rhythm_celebrations_hidden === 1,
  });
});

/** Item flags (3-state reading_list: read → rereading). source_key is the shared space. */
completionRoutes.post("/flag", zValidator("json", setFlagSchema), async (c) => {
  const userId = c.var.userId;
  const { source_key, flag, value } = c.req.valid("json");

  // item_flags shares the key space of completion_log → same anti-orphan guard. parseKey throws on a malformed key:
  // for the client it is the same case, unknown source.
  let sourceId: string;
  try {
    sourceId = parseKey(source_key).sourceId;
  } catch {
    return c.json({ error: "unknown_source" }, 422);
  }
  // In a SHARED source the flag is COMMON state ("rereading", the workout load): whoever has access (owner OR
  // member) reads and writes it, like /toggle. sourceAccess bars non-members (§9).
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "unknown_source" }, 422);

  if (value === null || value === undefined) {
    // unchecking deletes the COMMON flag by key: not restricted to who set it (otherwise the member cannot clear
    // it)
    await c.env.DB.prepare("DELETE FROM item_flags WHERE source_key = ?1 AND flag = ?2").bind(source_key, flag).run();
    return c.json({ source_key, flag, value: null });
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO item_flags (id, user_id, source_id, source_key, flag, value, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(source_key, flag) DO UPDATE SET value = ?6, user_id = ?2, source_id = ?3, updated_at = ?7`,
  )
    .bind(crypto.randomUUID(), userId, sourceId, source_key, flag, value, now)
    .run();

  return c.json({ source_key, flag, value });
});

/** Item flags of a source. Owner OR member (common state); without access → empty (§9, no leak). */
completionRoutes.get("/flags", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.query("source_id") ?? "";
  if (!sourceId) return c.json({ flags: [] });

  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ flags: [] });

  const rows = await c.env.DB.prepare("SELECT source_key, flag, value FROM item_flags WHERE source_id = ?1")
    .bind(sourceId)
    .all<{ source_key: string; flag: string; value: string | null }>();

  return c.json({ flags: rows.results });
});

/**
 * History of completed: items checked (done) in the last N days, with resolved title. Read-only, factual: "what you
 * did", not a scoreboard (no streak or score). A removed item leaves the history.
 */
completionRoutes.get("/history", async (c) => {
  const userId = c.var.userId;
  const asked = Number(c.req.query("days") ?? 30);
  // Without Premium, History is the same preview as Statistics: the last 7 days (counting today) in the account's
  // time zone, however much the client asks for.
  const full = await hasFeature(c.env.DB, userId, "statistics");
  const days = Math.min(full ? 365 : FREE_HISTORY_DAYS, Math.max(1, Number.isFinite(asked) ? Math.floor(asked) : 30));
  const user = await c.env.DB.prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  const timeZone = user?.time_zone ?? null;
  const firstDay = historyWindowStart(diaLocal(new Date(), timeZone), days);
  // Queries with a one-day slack in UTC and cuts by the account's local day.
  const since = new Date(Date.now() - (days + 1) * 86_400_000).toISOString();

  const fetched = await c.env.DB.prepare(
    `SELECT source_key, source_id, completed_at FROM completion_log
     WHERE user_id = ?1 AND done = 1 AND completed_at IS NOT NULL AND completed_at >= ?2
     ORDER BY completed_at DESC LIMIT 500`,
  )
    .bind(userId, since)
    .all<{ source_key: string; source_id: string | null; completed_at: string }>();
  const completions = {
    results: fetched.results.filter((row) => diaLocal(instanteDoBanco(row.completed_at), timeZone) >= firstDay),
  };

  // Resolves in JS: itemKey → item title; source_id → source title/color. 0023: title/title_enc/enc are Class C
  // (docs/ENCRYPTION.md). Without decrypting here, History would show every row blank as soon as encryption turned
  // on (decryptTitle accepts any row shaped {id,user_id,title,title_enc,enc}, whether from source_items or
  // sources).
  const items = await c.env.DB.prepare(`SELECT id, user_id, title, title_enc, enc FROM source_items WHERE user_id = ?1`)
    .bind(userId)
    .all<{ id: string; user_id: string; title: string; title_enc: string | null; enc: number }>();
  // table differs per row: `items` comes from source_items (the same AAD that encryptItemFields uses for the
  // title), `sources` comes from sources. Mixing the two would make GCM reject (wrong AAD).
  const itemTitle = new Map(
    await Promise.all(
      items.results.map(async (r) => [r.id, await decryptTitle(c.env.DB, c.env, "source_items", r)] as const),
    ),
  );
  const sources = await c.env.DB.prepare(
    `SELECT id, user_id, type, title, title_enc, enc, color FROM sources WHERE user_id = ?1`,
  )
    .bind(userId)
    .all<{
      id: string;
      user_id: string;
      type: string;
      title: string;
      title_enc: string | null;
      enc: number;
      color: string | null;
    }>();
  const srcById = new Map(
    await Promise.all(
      sources.results.map(
        async (r) =>
          [r.id, { title: await decryptTitle(c.env.DB, c.env, "sources", r), color: r.color, type: r.type }] as const,
      ),
    ),
  );

  const entries = completions.results.flatMap((row) => {
    let itemKey: string;
    try {
      itemKey = parseKey(row.source_key).itemKey;
    } catch {
      return [];
    }
    const title = itemTitle.get(itemKey);
    if (!title) return []; // removed item → out of history
    const src = row.source_id ? srcById.get(row.source_id) : undefined;
    return [
      {
        completed_at: row.completed_at,
        title,
        source_title: src?.title ?? null,
        source_type: src?.type ?? null,
        color: src?.color ?? null,
      },
    ];
  });

  return c.json({ entries, days, limited: !full });
});

/**
 * Reads the checked keys of a period (prefixed scope_key), to hydrate Today/sources.
 *
 * Extends to the SHARED sources the user sees (member OR owner with guests): a completion made by another member
 * must show crossed out for everyone. `authors` says WHO checked each key of a shared source (id → the UI resolves
 * the nickname later); in a personal source there is no author to expose (it is always oneself). Without sharing,
 * the query falls back to `user_id = ?1`, identical to the previous behavior (CONTRACTS §9 still green).
 */
completionRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const prefix = c.req.query("scope_prefix") ?? "";
  const shared = await sharedSourceIds(c.env.DB, userId);

  // HOT path (hydrates Today on every load). `shared` can reach hundreds (own sources with guests + memberships),
  // and an `IN` with one placeholder per id would exceed D1's ~100 parameter cap (→ 500 for people with many shared
  // sources). We slice `shared` into blocks of ≤90 and run one query per block in the SAME batch, merging by
  // source_key (unique PK → natural dedup). The `user_id = ?2` branch (own completions) repeats in each block; the
  // key dedup takes care of the repetition. Chunking here (not a subquery) because we already need the `shared`
  // LIST in memory for the `authors` map: reusing the same list keeps a single source of truth. Without a shared
  // source it is a single query, identical to before.
  type Row = { source_key: string; source_id: string | null; user_id: string };
  // The LIKE pattern is built HERE (JS) and bound whole in ?1, not `scope_key LIKE ?1 || '%'`. A `||` in the clause
  // is a runtime expression: the SQLite optimizer cannot see the prefix to turn it into an index range
  // (idx_completion_user_scope, migrations/0014). Binding the ready pattern, `col LIKE ?` gets the real "LIKE
  // optimization": same result, a range the index can use.
  const likePattern = prefix ? `${prefix}%` : null;
  const base = `SELECT source_key, source_id, user_id FROM completion_log
     WHERE done = 1 AND (?1 IS NULL OR scope_key LIKE ?1) AND `;
  const stmts = shared.length
    ? chunk(shared, 90).map((ids) =>
        c.env.DB.prepare(`${base}(user_id = ?2 OR source_id IN (${ids.map((_, i) => `?${i + 3}`).join(",")}))`).bind(
          likePattern,
          userId,
          ...ids,
        ),
      )
    : [c.env.DB.prepare(`${base}user_id = ?2`).bind(likePattern, userId)];

  const results = await c.env.DB.batch<Row>(stmts);
  const byKey = new Map<string, Row>();
  for (const res of results) for (const r of res.results) byKey.set(r.source_key, r);
  const rows = [...byKey.values()];

  const sharedSet = new Set(shared);
  const authors: Record<string, string> = {};
  for (const r of rows) {
    if (r.source_id && sharedSet.has(r.source_id)) authors[r.source_key] = r.user_id;
  }

  return c.json({ done_keys: rows.map((r) => r.source_key), authors });
});

import { Hono, type Context } from "hono";
import { zValidator } from "../lib/validator";
import { z } from "zod";
import type { AppBindings } from "../env";
import { readingSyncOperationSchema, readingSyncPullSchema } from "../../shared/reading/sync";
import { applyReadingOperation, pullReading, ReadingSyncError } from "../reading/sync";
import { sourceAccess } from "../lib/access";
import { isValidTimeZone } from "../../shared/region";
import { instantToZonedWall } from "../../shared/zonedTime";
import { libraryOperationSchema } from "../../shared/reading/library";
import { applyLibraryOperation, readReadingLibrary, ReadingLibraryError } from "../reading/library";
export const readingRoutes = new Hono<AppBindings>();
const status = {
  not_found: 404,
  not_reading: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
} as const;
readingRoutes.onError((error, c) =>
  error instanceof ReadingLibraryError
    ? c.json(
        { error: error.code },
        error.code === "not_found" ? 404 : error.code === "idempotency_conflict" ? 409 : 422,
      )
    : error instanceof ReadingSyncError
      ? c.json({ error: error.code }, status[error.code])
      : (() => {
          throw error;
        })(),
);
readingRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Reading-Account");
  if (expected && expected !== c.var.userId) throw new ReadingSyncError("invalid_sync_operation");
  await next();
});
readingRoutes.post("/sync/pull", zValidator("json", readingSyncPullSchema), async (c) =>
  c.json(await pullReading(c.env, c.var.userId, c.req.valid("json"))),
);
readingRoutes.post("/sync/push", zValidator("json", readingSyncOperationSchema), async (c) =>
  c.json(await applyReadingOperation(c.env, c.var.userId, c.req.valid("json"))),
);
readingRoutes.get("/library", async (c) => c.json(await readReadingLibrary(c.env, c.var.userId)));
readingRoutes.post("/library/operations", zValidator("json", libraryOperationSchema), async (c) =>
  c.json(await applyLibraryOperation(c.env, c.var.userId, c.req.valid("json"))),
);

const readingStatus = z.enum(["want_to_read", "reading", "paused", "finished", "abandoned"]);
const trackStatus = z.enum(["want_to_read", "reading", "paused", "abandoned"]);
const startTrack = z.object({ source_id: z.string().uuid(), status: trackStatus.default("want_to_read") }).strict();
const updateTrack = z
  .object({
    status: readingStatus.optional(),
    page: z.number().int().min(0).nullable().optional(),
    percent: z.number().min(0).max(100).nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "empty_update");
const todayEntry = z
  .object({ page: z.number().int().min(0).optional(), percent: z.number().min(0).max(100).optional() })
  .strict();

type ReadingTrack = {
  id: string;
  item_id: string;
  source_id: string;
  status: z.infer<typeof readingStatus>;
  progress_page: number | null;
  progress_percent: number | null;
  started_at: string;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
  today: number;
  daily_entries: number;
};

async function accessibleReading(c: Context<AppBindings>, sourceId: string) {
  const access = await sourceAccess(c.env.DB, sourceId, c.var.userId);
  if (!access || access.type !== "reading_list") return null;
  return access;
}

async function localDate(c: Context<AppBindings>) {
  const user = await c.env.DB.prepare("SELECT time_zone FROM users WHERE id=?1")
    .bind(c.var.userId)
    .first<{ time_zone: string | null }>();
  const now = new Date();
  return user?.time_zone && isValidTimeZone(user.time_zone)
    ? instantToZonedWall(now, user.time_zone).date
    : now.toISOString().slice(0, 10);
}

async function trackFor(c: Context<AppBindings>, trackId: string) {
  const track = await c.env.DB.prepare("SELECT * FROM reading_tracks WHERE id=?1 AND user_id=?2")
    .bind(trackId, c.var.userId)
    .first<ReadingTrack>();
  if (!track || !(await accessibleReading(c, track.source_id))) return null;
  return track;
}

/** Trackings are personal. Creating a new one never rewrites or deletes an earlier reading. */
readingRoutes.post("/items/:itemId/tracks", zValidator("json", startTrack), async (c) => {
  const userId = c.var.userId,
    itemId = c.req.param("itemId"),
    { source_id, status } = c.req.valid("json");
  if (!(await accessibleReading(c, source_id))) return c.json({ error: "not_found" }, 404);
  const item = await c.env.DB.prepare("SELECT id FROM source_items WHERE id=?1 AND source_id=?2")
    .bind(itemId, source_id)
    .first();
  if (!item) return c.json({ error: "not_found" }, 404);
  const now = new Date().toISOString(),
    id = crypto.randomUUID(),
    finished = null;
  await c.env.DB.prepare(
    `INSERT INTO reading_tracks(id,user_id,source_id,item_id,status,started_at,finished_at,created_at,updated_at)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?6,?6)`,
  )
    .bind(id, userId, source_id, itemId, status, now, finished)
    .run();
  return c.json(
    {
      track: {
        id,
        source_id,
        item_id: itemId,
        status,
        progress_page: null,
        progress_percent: null,
        started_at: now,
        finished_at: finished,
      },
    },
    201,
  );
});

readingRoutes.get("/tracks", async (c) => {
  const date = await localDate(c);
  const rows = await c.env.DB.prepare(
    `SELECT t.*,
    EXISTS(SELECT 1 FROM reading_daily_entries e WHERE e.track_id=t.id AND e.user_id=t.user_id AND e.local_date=?2) today,
    (SELECT COUNT(*) FROM reading_daily_entries e WHERE e.track_id=t.id AND e.user_id=t.user_id) daily_entries
    FROM reading_tracks t JOIN sources s ON s.id=t.source_id
    WHERE t.user_id=?1 AND s.type='reading_list' AND
    (s.user_id=?1 OR EXISTS(SELECT 1 FROM source_members m WHERE m.source_id=s.id AND m.user_id=?1))
    ORDER BY t.created_at DESC, t.rowid DESC`,
  )
    .bind(c.var.userId, date)
    .all<ReadingTrack>();
  return c.json({ tracks: rows.results.map((track) => ({ ...track, today: !!track.today })) });
});

readingRoutes.get("/sources/:sourceId/tracks", async (c) => {
  const sourceId = c.req.param("sourceId");
  if (!(await accessibleReading(c, sourceId))) return c.json({ error: "not_found" }, 404);
  const date = await localDate(c);
  const rows = await c.env.DB.prepare(
    `SELECT t.*, EXISTS(SELECT 1 FROM reading_daily_entries e WHERE e.track_id=t.id AND e.user_id=t.user_id AND e.local_date=?3) today,
      (SELECT COUNT(*) FROM reading_daily_entries e WHERE e.track_id=t.id AND e.user_id=t.user_id) daily_entries
    FROM reading_tracks t WHERE t.user_id=?1 AND t.source_id=?2 ORDER BY t.created_at DESC, t.rowid DESC`,
  )
    .bind(c.var.userId, sourceId, date)
    .all<ReadingTrack>();
  return c.json({ tracks: rows.results.map((track) => ({ ...track, today: !!track.today })) });
});

readingRoutes.patch("/tracks/:trackId", zValidator("json", updateTrack), async (c) => {
  const current = await trackFor(c, c.req.param("trackId"));
  if (!current) return c.json({ error: "not_found" }, 404);
  if (current.status === "finished") return c.json({ error: "finished_track_is_immutable" }, 409);
  const input = c.req.valid("json"),
    status = input.status ?? current.status;
  // Definitive completion has its own action; a state change never closes the book.
  if (input.status === "finished") return c.json({ error: "finish_requires_explicit_action" }, 422);
  const now = new Date().toISOString(),
    page = input.page === undefined ? current.progress_page : input.page,
    percent = input.percent === undefined ? current.progress_percent : input.percent;
  await c.env.DB.prepare(
    "UPDATE reading_tracks SET status=?1,progress_page=?2,progress_percent=?3,updated_at=?4 WHERE id=?5 AND user_id=?6",
  )
    .bind(status, page, percent, now, current.id, c.var.userId)
    .run();
  return c.json({ track: { ...current, status, progress_page: page, progress_percent: percent, updated_at: now } });
});

/** Records daily presence without touching the book status; the key prevents duplicates within the day. */
readingRoutes.post("/tracks/:trackId/today", zValidator("json", todayEntry), async (c) => {
  const track = await trackFor(c, c.req.param("trackId"));
  if (!track) return c.json({ error: "not_found" }, 404);
  const input = c.req.valid("json"),
    now = new Date().toISOString(),
    date = await localDate(c);
  const page = input.page ?? track.progress_page,
    percent = input.percent ?? track.progress_percent;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO reading_daily_entries(user_id,track_id,local_date,page,percent,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?6)
      ON CONFLICT(user_id,track_id,local_date) DO UPDATE SET page=excluded.page,percent=excluded.percent,updated_at=excluded.updated_at`,
    ).bind(c.var.userId, track.id, date, page, percent, now),
    c.env.DB.prepare(
      "UPDATE reading_tracks SET progress_page=?1,progress_percent=?2,updated_at=?3 WHERE id=?4 AND user_id=?5",
    ).bind(page, percent, now, track.id, c.var.userId),
  ]);
  return c.json({ track_id: track.id, local_date: date, status: track.status, page, percent });
});

/** The only operation that changes the tracking to finished. */
readingRoutes.post("/tracks/:trackId/finish", zValidator("json", z.object({}).strict()), async (c) => {
  const track = await trackFor(c, c.req.param("trackId"));
  if (!track) return c.json({ error: "not_found" }, 404);
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    "UPDATE reading_tracks SET status='finished',finished_at=?1,updated_at=?1 WHERE id=?2 AND user_id=?3",
  )
    .bind(now, track.id, c.var.userId)
    .run();
  return c.json({ track: { ...track, status: "finished", finished_at: now, updated_at: now } });
});

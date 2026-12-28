import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { rhythmSyncOperationSchema, rhythmSyncPullSchema } from "../../shared/rhythm/sync";
import { applyRhythmOperation, pullRhythm, RhythmSyncError } from "../rhythm/sync";
export const rhythmRoutes = new Hono<AppBindings>();
const status = {
  not_found: 404,
  not_rhythm: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
} as const;
rhythmRoutes.onError((error, c) =>
  error instanceof RhythmSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
rhythmRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Rhythm-Account");
  if (expected && expected !== c.var.userId) throw new RhythmSyncError("invalid_sync_operation");
  await next();
});
rhythmRoutes.post("/sync/pull", zValidator("json", rhythmSyncPullSchema), async (c) =>
  c.json(await pullRhythm(c.env, c.var.userId, c.req.valid("json"))),
);
rhythmRoutes.post("/sync/push", zValidator("json", rhythmSyncOperationSchema), async (c) =>
  c.json(await applyRhythmOperation(c.env, c.var.userId, c.req.valid("json"))),
);

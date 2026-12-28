import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { noteSyncOperationSchema, noteSyncPullSchema } from "../../shared/note/sync";
import { applyNoteOperation, NoteSyncError, pullNote } from "../note/sync";
export const noteRoutes = new Hono<AppBindings>();
const status = { not_found: 404, invalid_cursor: 400, idempotency_conflict: 409, invalid_sync_operation: 400 } as const;
noteRoutes.onError((error, c) =>
  error instanceof NoteSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
noteRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Note-Account");
  if (expected && expected !== c.var.userId) throw new NoteSyncError("invalid_sync_operation");
  await next();
});
noteRoutes.post("/sync/pull", zValidator("json", noteSyncPullSchema), async (c) =>
  c.json(await pullNote(c.env, c.var.userId, c.req.valid("json"))),
);
noteRoutes.post("/sync/push", zValidator("json", noteSyncOperationSchema), async (c) =>
  c.json(await applyNoteOperation(c.env, c.var.userId, c.req.valid("json"))),
);

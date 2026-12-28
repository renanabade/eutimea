import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { writingSyncOperationSchema, writingSyncPullSchema } from "../../shared/writing/sync";
import { applyWritingOperation, pullWriting, WritingSyncError } from "../writing/sync";

export const writingSyncRoutes = new Hono<AppBindings>();
const status = {
  not_found: 404,
  forbidden: 403,
  invalid_cursor: 400,
  idempotency_conflict: 409,
  invalid_sync_operation: 422,
  resource_id_unavailable: 409,
} as const;
writingSyncRoutes.onError((error, c) =>
  error instanceof WritingSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
writingSyncRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Writing-Account");
  if (expected && expected !== c.var.userId) throw new WritingSyncError("invalid_sync_operation");
  await next();
});
writingSyncRoutes.post("/pull", zValidator("json", writingSyncPullSchema), async (c) =>
  c.json(await pullWriting(c.env, c.var.userId, c.req.valid("json"))),
);
writingSyncRoutes.post("/push", zValidator("json", writingSyncOperationSchema), async (c) =>
  c.json(await applyWritingOperation(c.env, c.var.userId, c.req.valid("json"))),
);

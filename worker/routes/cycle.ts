import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { cycleSyncOperationSchema, cycleSyncPullSchema } from "../../shared/cycle/sync";
import { applyCycleOperation, pullCycle, CycleSyncError } from "../cycle/sync";
export const cycleRoutes = new Hono<AppBindings>();
const status = {
  not_found: 404,
  not_cycle: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
} as const;
cycleRoutes.onError((error, c) =>
  error instanceof CycleSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
cycleRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Cycle-Account");
  if (expected && expected !== c.var.userId) throw new CycleSyncError("invalid_sync_operation");
  await next();
});
cycleRoutes.post("/sync/pull", zValidator("json", cycleSyncPullSchema), async (c) =>
  c.json(await pullCycle(c.env, c.var.userId, c.req.valid("json"))),
);
cycleRoutes.post("/sync/push", zValidator("json", cycleSyncOperationSchema), async (c) =>
  c.json(await applyCycleOperation(c.env, c.var.userId, c.req.valid("json"))),
);

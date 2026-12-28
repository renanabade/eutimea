import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { academicSyncOperationSchema, academicSyncPullSchema } from "../../shared/academic/sync";
import { AcademicSyncError, applyAcademicOperation, pullAcademic } from "../academic/sync";

export const academicRoutes = new Hono<AppBindings>();
const status = {
  not_found: 404,
  not_academic: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
} as const;
academicRoutes.onError((error, c) =>
  error instanceof AcademicSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
academicRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Academic-Account");
  if (expected && expected !== c.var.userId) throw new AcademicSyncError("invalid_sync_operation");
  await next();
});
academicRoutes.post("/sync/pull", zValidator("json", academicSyncPullSchema), async (c) =>
  c.json(await pullAcademic(c.env, c.var.userId, c.req.valid("json"))),
);
academicRoutes.post("/sync/push", zValidator("json", academicSyncOperationSchema), async (c) =>
  c.json(await applyAcademicOperation(c.env, c.var.userId, c.req.valid("json"))),
);

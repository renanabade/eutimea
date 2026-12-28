import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { taskSyncOperationSchema, taskSyncPullSchema } from "../../shared/tasks/sync";
import { applyTaskOperation, pullTasks, TaskSyncError, type TaskSyncErrorCode } from "../tasks/sync";

export const taskRoutes = new Hono<AppBindings>();
const statuses = {
  not_found: 404,
  not_tasks: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
  account_mismatch: 409,
} as const satisfies Record<TaskSyncErrorCode, number>;
taskRoutes.onError((error, c) => {
  if (error instanceof TaskSyncError) return c.json({ error: error.code }, statuses[error.code]);
  throw error;
});
taskRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Tasks-Account");
  if (expected && expected !== c.var.userId) throw new TaskSyncError("account_mismatch");
  await next();
});
taskRoutes.post("/sync/pull", zValidator("json", taskSyncPullSchema), async (c) =>
  c.json(await pullTasks(c.env, c.var.userId, c.req.valid("json"))),
);
taskRoutes.post("/sync/push", zValidator("json", taskSyncOperationSchema), async (c) =>
  c.json(await applyTaskOperation(c.env, c.var.userId, c.req.valid("json"))),
);

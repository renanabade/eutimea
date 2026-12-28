import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { listSyncOperationSchema, listSyncPullSchema } from "../../shared/list/sync";
import { applyListOperation, pullLists, ListSyncError, type ListSyncErrorCode } from "../list/sync";

export const listRoutes = new Hono<AppBindings>();
const statuses = {
  not_found: 404,
  not_list: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
  account_mismatch: 409,
} as const satisfies Record<ListSyncErrorCode, number>;
listRoutes.onError((error, c) => {
  if (error instanceof ListSyncError) return c.json({ error: error.code }, statuses[error.code]);
  throw error;
});
listRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-List-Account");
  if (expected && expected !== c.var.userId) throw new ListSyncError("account_mismatch");
  await next();
});
listRoutes.post("/sync/pull", zValidator("json", listSyncPullSchema), async (c) =>
  c.json(await pullLists(c.env, c.var.userId, c.req.valid("json"))),
);
listRoutes.post("/sync/push", zValidator("json", listSyncOperationSchema), async (c) =>
  c.json(await applyListOperation(c.env, c.var.userId, c.req.valid("json"))),
);

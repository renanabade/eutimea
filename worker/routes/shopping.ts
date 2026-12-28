import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { shoppingSyncOperationSchema, shoppingSyncPullSchema } from "../../shared/shopping/sync";
import { applyShoppingOperation, pullShopping, ShoppingSyncError } from "../shopping/sync";
export const shoppingRoutes = new Hono<AppBindings>();
const status = {
  not_found: 404,
  not_shopping: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
} as const;
shoppingRoutes.onError((error, c) =>
  error instanceof ShoppingSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
shoppingRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Shopping-Account");
  if (expected && expected !== c.var.userId) throw new ShoppingSyncError("invalid_sync_operation");
  await next();
});
shoppingRoutes.post("/sync/pull", zValidator("json", shoppingSyncPullSchema), async (c) =>
  c.json(await pullShopping(c.env, c.var.userId, c.req.valid("json"))),
);
shoppingRoutes.post("/sync/push", zValidator("json", shoppingSyncOperationSchema), async (c) =>
  c.json(await applyShoppingOperation(c.env, c.var.userId, c.req.valid("json"))),
);

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { organizationSyncOperationSchema, organizationSyncPullSchema } from "../../shared/organization/sync";
import { applyOrganizationOperation, OrganizationSyncError, pullOrganization } from "../organization/sync";
export const organizationSyncRoutes = new Hono<AppBindings>();
const status = { not_found: 404, invalid_cursor: 400, idempotency_conflict: 409, invalid_sync_operation: 422 } as const;
organizationSyncRoutes.onError((e, c) =>
  e instanceof OrganizationSyncError
    ? c.json({ error: e.code }, status[e.code])
    : (() => {
        throw e;
      })(),
);
organizationSyncRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Organization-Account");
  if (expected && expected !== c.var.userId) throw new OrganizationSyncError("invalid_sync_operation");
  await next();
});
organizationSyncRoutes.post("/pull", zValidator("json", organizationSyncPullSchema), async (c) =>
  c.json(await pullOrganization(c.env, c.var.userId, c.req.valid("json"))),
);
organizationSyncRoutes.post("/push", zValidator("json", organizationSyncOperationSchema), async (c) =>
  c.json(await applyOrganizationOperation(c.env, c.var.userId, c.req.valid("json"))),
);

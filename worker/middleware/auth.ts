// worker/middleware/auth.ts: cookie session (D1). Resolves userId and injects it into the context.
//
// CONTRACTS.md §9: D1 has no row-level security; EVERY query is scoped by the session userId. Forgetting it here
// (or in the routes) leaks data between accounts. Covered by a test.

import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../env";
import { resolveUserId } from "../auth/session";

/** Blocks the route if there is no valid session; otherwise injects c.var.userId. */
export const requireAuth: MiddlewareHandler<AppBindings> = async (c, next) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  c.set("userId", userId);
  await next();
};

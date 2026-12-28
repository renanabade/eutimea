// worker/middleware/auth.ts — sessão por cookie (D1). Resolve userId e o injeta no contexto.
//
// CONTRACTS.md §9: D1 não tem row-level security; TODO query escopa por userId da sessão.
// Esquecer aqui (ou nas rotas) vaza dado entre contas. Coberto por teste.

import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../env";
import { resolveUserId } from "../auth/session";

/** Bloqueia a rota se não houver sessão válida; senão injeta c.var.userId. */
export const requireAuth: MiddlewareHandler<AppBindings> = async (c, next) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  c.set("userId", userId);
  await next();
};

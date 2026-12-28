import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { agendaSyncOperationSchema, agendaSyncPullSchema } from "../../shared/agenda/sync";
import { AgendaSyncError, applyAgendaOperation, pullAgenda } from "../agenda/sync";

export const agendaSyncRoutes = new Hono<AppBindings>();
const status = {
  read_only: 403,
  not_found: 404,
  not_agenda: 422,
  idempotency_conflict: 409,
  invalid_sync_operation: 400,
  invalid_cursor: 400,
  resource_id_unavailable: 409,
} as const;
agendaSyncRoutes.onError((error, c) =>
  error instanceof AgendaSyncError
    ? c.json({ error: error.code }, status[error.code])
    : (() => {
        throw error;
      })(),
);
agendaSyncRoutes.use("*", async (c, next) => {
  const expected = c.req.header("X-Agenda-Account");
  if (expected && expected !== c.var.userId) throw new AgendaSyncError("invalid_sync_operation");
  await next();
});
agendaSyncRoutes.post("/pull", zValidator("json", agendaSyncPullSchema), async (c) =>
  c.json(await pullAgenda(c.env, c.var.userId, c.req.valid("json"))),
);
agendaSyncRoutes.post("/push", zValidator("json", agendaSyncOperationSchema), async (c) =>
  c.json(await applyAgendaOperation(c.env, c.var.userId, c.req.valid("json"))),
);

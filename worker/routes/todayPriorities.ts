// worker/routes/todayPriorities.ts: GET/PUT of the day's priorities (CONTRACTS.md §18).
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "../lib/validator";
import { isoDateStr } from "../../shared/dateSchema";
import { todayPrioritiesSchema } from "../../shared/todayPriorities";
import { readTodayPriorities, saveTodayPriorities } from "../today/priorities";
import type { AppBindings } from "../env";

export const todayPrioritiesRoutes = new Hono<AppBindings>();

todayPrioritiesRoutes.get("/", zValidator("query", z.object({ date: isoDateStr })), async (c) =>
  c.json(await readTodayPriorities(c.env.DB, c.var.userId, c.req.valid("query").date)),
);

todayPrioritiesRoutes.put("/", zValidator("json", todayPrioritiesSchema), async (c) => {
  const result = await saveTodayPriorities(c.env.DB, c.var.userId, c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.error }, 404);
  return c.json(result.data);
});

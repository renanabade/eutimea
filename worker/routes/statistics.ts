import { Hono } from "hono";
import type { AppBindings } from "../env";
import { requireFeature } from "../lib/entitlements";
import { personalInsights, personalStatistics, personalStatisticsPreview } from "../lib/statistics";
import { STATISTICS_PERIODS, type StatisticsPeriod } from "../../shared/statistics";

export const statisticsRoutes = new Hono<AppBindings>();

// Counted for every account; the detail is Premium. The preview returns only totals of the session itself.
statisticsRoutes.get("/preview", async (c) => c.json(await personalStatisticsPreview(c.env, c.var.userId)));

// Routine patterns: every account sees the best period (7 days); the other patterns and the 30-day window are
// Premium, and without it not even the value leaves here (metadata only).
statisticsRoutes.get("/insights", async (c) => {
  const denied = await requireFeature(c.env, c.var.userId, "statistics");
  return c.json(await personalInsights(c.env, c.var.userId, !denied));
});

statisticsRoutes.get("/", async (c) => {
  // Without Premium, the current week becomes the preview of the last 7 days; the rest is the limit (402).
  const denied = await requireFeature(c.env, c.var.userId, "statistics");
  const period = c.req.query("period") ?? "week";
  const date = c.req.query("date") ?? "";
  if (!(STATISTICS_PERIODS as readonly string[]).includes(period) || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return c.json({ error: "invalid_period" }, 422);
  try {
    return c.json(
      await personalStatistics(c.env, c.var.userId, period as StatisticsPeriod, date, new Date(), !!denied),
    );
  } catch (error) {
    if (denied && error instanceof Error && error.message === "preview_limit")
      return c.json({ ...denied, limit: "statistics_days" }, 402);
    if (error instanceof Error && (error.message === "invalid_date" || error.message === "period_out_of_range"))
      return c.json({ error: error.message }, 422);
    throw error;
  }
});

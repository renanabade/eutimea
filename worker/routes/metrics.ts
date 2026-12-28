import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { productMetricEventSchema } from "../../shared/productMetrics";
import type { AppBindings } from "../env";
import { recordProductMetric } from "../lib/productMetrics";
import { onboardingMetricSchema } from "../../shared/onboardingMetrics";
import { onboardingActionSchema } from "../../shared/onboardingActions";
import { onboardingJourneyMetricSchema } from "../../shared/onboardingJourneyMetrics";
import { bootTimingSchema } from "../../shared/performanceMetrics";

export const metricRoutes = new Hono<AppBindings>();

metricRoutes.post("/onboarding-journey", zValidator("json", onboardingJourneyMetricSchema), async (c) => {
  const input = c.req.valid("json");
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO onboarding_journey_events(user_id,event,action_kind)
    SELECT id,?2,?3 FROM users WHERE id=?1 AND product_metrics_enabled=1`,
  )
    .bind(c.var.userId, input.event, "action_kind" in input ? input.action_kind : "none")
    .run();
  return c.json({ accepted: true });
});

metricRoutes.post("/onboarding-action", zValidator("json", onboardingActionSchema), async (c) => {
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO onboarding_action_events(user_id,event)
    SELECT id,?2 FROM users WHERE id=?1 AND product_metrics_enabled=1`,
  )
    .bind(c.var.userId, c.req.valid("json").event)
    .run();
  return c.json({ accepted: true });
});

metricRoutes.post("/onboarding", zValidator("json", onboardingMetricSchema), async (c) => {
  const { event } = c.req.valid("json");
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO onboarding_metric_events(user_id,event)
    SELECT id,?2 FROM users WHERE id=?1 AND product_metrics_enabled=1`,
  )
    .bind(c.var.userId, event)
    .run();
  return c.json({ accepted: true });
});

// Tempos de abertura (#47): vão só para o Workers Logs, sem user_id, para tirar p50/p95.
metricRoutes.post("/boot-timing", zValidator("json", bootTimingSchema), (c) => {
  console.log(JSON.stringify({ event: "perf_boot", ...c.req.valid("json") }));
  return c.json({ accepted: true });
});

metricRoutes.post("/event", zValidator("json", productMetricEventSchema), async (c) => {
  const input = c.req.valid("json");
  await recordProductMetric(c.env.DB, c.var.userId, input.event, input.occurrence_id);
  // Opt-out e repetição conservam o mesmo contrato para o emissor não virar fonte de estado.
  return c.json({ accepted: true });
});

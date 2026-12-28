import { Hono } from "hono";
import type { AppBindings } from "../env";
import { BillingConflict } from "../lib/billingLifecycle";
import { recordProductMetric } from "../lib/productMetrics";
import { ipCountry } from "../lib/priceCountry";
import {
  applyStripeEvent,
  billingStatus,
  createCheckout,
  createPortal,
  verifyStripeSignature,
  type BillingCycle,
} from "../lib/billing";

export const billingRoutes = new Hono<AppBindings>();

billingRoutes.get("/status", async (c) => c.json(await billingStatus(c.env.DB, c.var.userId, c.env)));

billingRoutes.post("/checkout", async (c) => {
  let body: { cycle?: unknown; method?: unknown; return_to?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_billing_cycle" }, 400);
  }
  if (body.cycle !== "monthly" && body.cycle !== "annual" && body.cycle !== "lifetime")
    return c.json({ error: "invalid_billing_cycle" }, 400);
  if (body.return_to !== undefined && body.return_to !== "onboarding" && body.return_to !== "settings")
    return c.json({ error: "invalid_return_to" }, 400);
  // Pix foi removido do produto: não aceitamos nem o campo legado para não reabrir o fluxo por API.
  if (body.method !== undefined && body.method !== "card") return c.json({ error: "invalid_billing_method" }, 400);
  // A compra avulsa de vitalício (3× o anual) foi desligada de vez, com ou sem Lote Fundador. Quem já
  // comprou continua vitalício; o webhook ainda honra uma sessão paga que chegue atrasada.
  if (body.cycle === "lifetime") return c.json({ error: "lifetime_ended" }, 409);
  try {
    const country = ipCountry((n) => c.req.header(n));
    const url = await createCheckout(c.env, c.var.userId, body.cycle as BillingCycle, body.return_to, country);
    await recordProductMetric(c.env.DB, c.var.userId, "checkout_start");
    return c.json({ url });
  } catch (err) {
    if (err instanceof BillingConflict) return c.json({ error: err.message }, 409);
    console.error("billing_checkout_failed", err instanceof Error ? err.message : "unknown");
    return c.json({ error: "billing_unavailable" }, 503);
  }
});

billingRoutes.post("/portal", async (c) => {
  try {
    const url = await createPortal(c.env, c.var.userId);
    return url ? c.json({ url }) : c.json({ error: "no_billing_account" }, 404);
  } catch (err) {
    console.error("billing_portal_failed", err instanceof Error ? err.message : "unknown");
    return c.json({ error: "billing_unavailable" }, 503);
  }
});

export const billingWebhookRoutes = new Hono<AppBindings>();
billingWebhookRoutes.post("/webhook", async (c) => {
  const body = await c.req.raw.text();
  const valid = await verifyStripeSignature(c.env.STRIPE_WEBHOOK_SECRET, body, c.req.header("stripe-signature"));
  if (!valid) return c.json({ error: "invalid_webhook_signature" }, 400);
  let event: { id: string; type: string; data: { object: any } };
  try {
    event = JSON.parse(body);
  } catch {
    return c.json({ error: "invalid_webhook" }, 400);
  }
  if (!event?.id || !event?.type || !event.data?.object) return c.json({ error: "invalid_webhook" }, 400);
  const applied = await applyStripeEvent(c.env, event);
  return c.json({ received: true, ...(applied ? {} : { duplicate: true }) });
});

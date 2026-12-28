import { Hono } from "hono";
import type { AppBindings } from "../env";
import { nativePurchaseConfig, syncNativePurchase } from "../lib/nativePurchases";
import { safeEqualStrings } from "../lib/safeEqual";

export const nativePurchaseRoutes = new Hono<AppBindings>();

nativePurchaseRoutes.get("/config", (c) => {
  const platform = c.req.query("platform");
  if (platform !== "ios" && platform !== "android") return c.json({ error: "invalid_platform" }, 400);
  return c.json(nativePurchaseConfig(c.env, platform));
});

nativePurchaseRoutes.post("/sync", async (c) => {
  if (!c.env.REVENUECAT_SECRET_KEY) return c.json({ error: "native_purchases_unavailable" }, 503);
  try {
    return c.json(await syncNativePurchase(c.env, c.var.userId));
  } catch (error) {
    console.error("native_purchase_sync_failed", error instanceof Error ? error.message : "unknown");
    return c.json({ error: "native_purchase_verification_failed" }, 503);
  }
});

export const nativePurchaseWebhookRoutes = new Hono<AppBindings>();
nativePurchaseWebhookRoutes.post("/webhook", async (c) => {
  const expected = c.env.REVENUECAT_WEBHOOK_AUTH;
  const actual = c.req.header("authorization");
  if (!expected || !actual || !(await safeEqualStrings(actual, expected)))
    return c.json({ error: "invalid_webhook_signature" }, 401);
  const body = await c.req
    .json<{
      event?: {
        app_user_id?: unknown;
        original_app_user_id?: unknown;
        aliases?: unknown;
        transferred_from?: unknown;
        transferred_to?: unknown;
      };
    }>()
    .catch(() => null);
  if (!body?.event) return c.json({ error: "invalid_webhook" }, 400);
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  // TRANSFER (D6, docs/ARCHITECTURE.md): the purchase moved between app user ids; both sides are
  // rechecked against RevenueCat, so the previous owner loses access and the new one gains it now.
  const candidates = [
    body.event.app_user_id,
    body.event.original_app_user_id,
    ...list(body.event.aliases),
    ...list(body.event.transferred_from),
    ...list(body.event.transferred_to),
  ];
  const userIds = [...new Set(candidates.filter((id): id is string => typeof id === "string" && id.length <= 100))];
  if (!userIds.length) return c.json({ error: "invalid_webhook" }, 400);
  try {
    for (const userId of userIds) {
      if (!(await c.env.DB.prepare("SELECT 1 FROM users WHERE id=?1").bind(userId).first())) continue;
      await syncNativePurchase(c.env, userId);
    }
    return c.json({ received: true });
  } catch (error) {
    console.error("native_purchase_webhook_failed", error instanceof Error ? error.message : "unknown");
    return c.json({ error: "native_purchase_verification_failed" }, 503);
  }
});

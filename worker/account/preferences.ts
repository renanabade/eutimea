import type { Env } from "../env";
import { updateMeSchema, type UpdateMe } from "../../shared/schemas";
import { hasFeature } from "../lib/entitlements";
import { canUseTheme, isKnownTheme, isPremiumTheme } from "../../shared/themes";

/** Shared by Settings and the Assistant. The account ID always comes from the session. */
export async function readAccountPreferences(env: Env, userId: string) {
  const row = await env.DB.prepare(
    `SELECT id,display_name,avatar,theme,color_mode,locale,currency,
    product_metrics_enabled,rhythm_progress_hidden,rhythm_celebrations_hidden,friends_hidden,nudge_push_off,week_start
    FROM users WHERE id=?1`,
  )
    .bind(userId)
    .first<Record<string, unknown>>();
  if (!row) return null;
  const claims = await env.DB.prepare("SELECT theme FROM theme_claims WHERE user_id=?1 ORDER BY claimed_at,theme")
    .bind(userId)
    .all<{ theme: string }>();
  return {
    id: row.id,
    display_name: row.display_name,
    avatar: typeof row.avatar === "string" ? row.avatar : null,
    theme: row.theme,
    color_mode: row.color_mode,
    locale: row.locale,
    currency: row.currency,
    theme_claims: claims.results.map((x) => x.theme),
    product_metrics_enabled: row.product_metrics_enabled === 1,
    rhythm_progress_hidden: row.rhythm_progress_hidden === 1,
    rhythm_celebrations_hidden: row.rhythm_celebrations_hidden === 1,
    friends_hidden: row.friends_hidden === 1,
    nudge_push_off: row.nudge_push_off === 1,
    week_start: typeof row.week_start === "number" ? row.week_start : null,
    time_zone: typeof row.time_zone === "string" ? row.time_zone : null,
  };
}

export async function updateAccountPreferences(env: Env, userId: string, raw: UpdateMe) {
  const body = updateMeSchema.parse(raw);
  if (body.theme !== undefined) {
    if (!isKnownTheme(body.theme)) return { ok: false as const, error: "unknown_theme", status: 422 as const };
    const [claims, premiumThemes] = await Promise.all([
      env.DB.prepare("SELECT theme FROM theme_claims WHERE user_id=?1 ORDER BY claimed_at,theme")
        .bind(userId)
        .all<{ theme: string }>(),
      hasFeature(env.DB, userId, "themes"),
    ]);
    if (!canUseTheme(body.theme, { claims: claims.results.map((x) => x.theme), premiumThemes })) {
      return {
        ok: false as const,
        error: "premium_required",
        status: 402 as const,
        feature: "themes",
        theme: body.theme,
      };
    }
  }
  const fields = [
    "theme",
    "color_mode",
    "locale",
    "display_name",
    "avatar",
    "currency",
    "product_metrics_enabled",
    "rhythm_progress_hidden",
    "rhythm_celebrations_hidden",
    "friends_hidden",
    "nudge_push_off",
    "week_start",
    "time_zone",
  ] as const;
  const changes = fields.filter((field) => body[field] !== undefined);
  if (!changes.length) return { ok: false as const, error: "nothing_to_update", status: 400 as const };
  const values = changes.map((field) => (typeof body[field] === "boolean" ? Number(body[field]) : body[field]));
  const update = env.DB.prepare(
    `UPDATE users SET ${changes.map((field, i) => `${field}=?${i + 1}`).join(",")},updated_at=datetime('now') WHERE id=?${changes.length + 1}`,
  ).bind(...values, userId);
  if (body.product_metrics_enabled === false) {
    await env.DB.batch([
      update,
      env.DB.prepare("DELETE FROM product_metric_events WHERE user_id=?1").bind(userId),
      env.DB.prepare("DELETE FROM onboarding_metric_events WHERE user_id=?1").bind(userId),
      env.DB.prepare("DELETE FROM onboarding_action_events WHERE user_id=?1").bind(userId),
      env.DB.prepare("DELETE FROM onboarding_journey_events WHERE user_id=?1").bind(userId),
    ]);
  } else await update.run();
  // Free themes become durable claims. Paid themes remain gated by the current entitlement.
  if (body.theme && !isPremiumTheme(body.theme)) {
    await env.DB.prepare("INSERT OR IGNORE INTO theme_claims(id,user_id,theme) VALUES(?1,?2,?3)")
      .bind(crypto.randomUUID(), userId, body.theme)
      .run();
  }
  return {
    ok: true as const,
    data: {
      kind: "account_preferences",
      id: userId,
      expected: Object.fromEntries(changes.map((field) => [field, body[field]])),
    },
  };
}

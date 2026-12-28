// worker/middleware/ratelimit.ts: IN-MEMORY sliding window per IP, only for auth routes.
//
// HONESTY about the reach: the Map lives in the isolate. Each Cloudflare PoP (and each new isolate after eviction
// or deploy) starts from zero, so an attacker spread across PoPs is not contained by this. It is the cheap layer
// that handles the common case (a script hitting the same endpoint through the same path); in PRODUCTION a WAF Rate
// Limiting rule in the Cloudflare dashboard should be added (that one counts across the whole edge). For a beta of
// 5 to 10 people, the cost of something stronger (Durable Object/KV) is not justified yet.

import type { Context, Next } from "hono";
import type { AppBindings } from "../env";

// key "rule:identity" → timestamps (ms) of the hits within the window.
const hits = new Map<string, number[]>();

// Cap on distinct keys: without it, mass-forged IPs bloat the Map until the isolate dies of memory. When exceeded,
// we forget everything: the worst case is ONE extra burst per key.
const MAX_KEYS = 10_000;

/**
 * Limits `max` requests per `windowMs` per IP (CF-Connecting-IP; 'local' in dev, where the header does not exist).
 * Authenticated routes that represent individual consumption may pass `assistant`: in that case the key is the
 * userId, so different accounts behind the same NAT do not consume each other's quota. Exceeded → 429
 * {error:'rate_limited'} and the hit does NOT count (otherwise someone blocked never gets out of the block within
 * the window).
 */
export function rateLimit(
  rule: string,
  max: number,
  windowMs: number,
  binding?: "RL_LOGIN" | "RL_REGISTER" | "RL_ICS_FETCH" | "RL_ASSISTANT",
) {
  return async (c: Context<AppBindings>, next: Next) => {
    const ip = c.req.header("CF-Connecting-IP") ?? "local";
    const identity = rule === "assistant" && c.var.userId ? c.var.userId : ip;
    const key = `${rule}:${identity}`;

    // 1) EDGE: if the binding exists (production), it counts across the whole PoP, stronger than the Map and
    //    resistant to isolate eviction and distributed attackers. `windowMs` is ignored here: the window is the one
    //    in wrangler.toml (60s). Absent (local dev) → falls back to the code below.
    const edge = binding ? c.env[binding] : undefined;
    if (edge) {
      const { success } = await edge.limit({ key });
      if (!success) return c.json({ error: "rate_limited" }, 429);
      await next();
      return;
    }

    // 2) In-memory FALLBACK (local dev / no binding): sliding window per isolate.
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return c.json({ error: "rate_limited" }, 429);
    }

    if (hits.size >= MAX_KEYS && !hits.has(key)) hits.clear();
    recent.push(now);
    hits.set(key, recent);

    await next();
  };
}

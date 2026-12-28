// worker/routes/adminCrypto.ts: activation of MANDATORY encryption (docs/ENCRYPTION.md, item A of the
// pre-production security review). An OPERATOR route, not a user one: it does not sit behind an account session
// (nobody "activates encryption from the app"). It sits behind its own secret (`CRYPTO_ADMIN_SECRET`, Workers
// Secret, same pattern as STRIPE_SECRET_KEY/TURNSTILE_SECRET_KEY), compared in CONSTANT TIME
// (worker/lib/safeEqual.ts) so the secret does not leak through timing.
//
// Why an HTTP route and not just direct SQL: it can be automated (CI, runbook) without requiring D1 console access
// for this specific step. But a button to TURN IT OFF deliberately does NOT exist here or anywhere in the code
// (worker/lib/contentCrypto.ts activateCryptoState only goes off→active). Reverting is direct SQL, deliberate,
// outside the code: see migration 0024.
//
// Mounted in worker/index.ts WITHOUT `requireAuth` (it is not an account action) and with a rate limit (same risk
// family as /auth/reset: no session, open to brute-forcing the secret).

import { Hono } from "hono";
import type { AppBindings } from "../env";
import {
  activateCryptoState,
  backfillRescueWraps,
  contentCryptoEnabled,
  getCryptoState,
  runCryptoSelfTest,
} from "../lib/contentCrypto";
import { safeEqualStrings } from "../lib/safeEqual";

export const adminCryptoRoutes = new Hono<AppBindings>();

/**
 * Checks the `x-crypto-admin-secret` header against `env.CRYPTO_ADMIN_SECRET`, in constant time. Without the secret
 * CONFIGURED in the environment, the route NEVER authorizes anything (fail-closed): there is no "open mode" by
 * configuration mistake.
 */
async function isAuthorized(secret: string | undefined, given: string): Promise<boolean> {
  if (!secret) return false;
  return safeEqualStrings(given, secret);
}

/**
 * GET /admin/crypto/state: visibility for the runbook (confirms the state before and after activating, without
 * needing direct D1 access). Reveals no secret, but still requires the header: symmetry with /activate and no new
 * unprotected surface.
 */
adminCryptoRoutes.get("/state", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  const state = await getCryptoState(c.env.DB);
  return c.json({ state, content_kek_present: contentCryptoEnabled(c.env) });
});

/**
 * POST /admin/crypto/activate: turns on 'active' (one way, see worker/lib/contentCrypto.ts). Step 10 of the deploy
 * runbook (docs/ENCRYPTION.md): only after the backfill has converted legacy data, otherwise accounts not yet
 * converted would start returning 503 immediately (Failure A is about protecting AFTER it is ready, not about
 * blocking the migration).
 */
adminCryptoRoutes.post("/activate", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  if (!contentCryptoEnabled(c.env)) return c.json({ error: "content_kek_missing" }, 422);
  const state = await activateCryptoState(c.env.DB, c.env);
  return c.json({ state });
});

/**
 * POST /admin/crypto/selftest: step 11 of the runbook (docs/ENCRYPTION.md): proves, AFTER the KEK is live (step 10)
 * and BEFORE flipping the state to 'active' (step 12, point of no return), that encrypt → decrypt → compare works
 * correctly. Runs entirely with an EPHEMERAL in-memory DEK (worker/lib/contentCrypto.ts runCryptoSelfTest): never
 * calls `getOrCreateDek`, never writes anything to the database, never touches a user account. Also returns the
 * current state and a fingerprint of the KEK (never the key) to check the recovery copy from step 4. 422 when any
 * test fails, never 200 with a partially false `checks`.
 */
adminCryptoRoutes.post("/selftest", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  const result = await runCryptoSelfTest(c.env.DB, c.env);
  return c.json(result, result.ok ? 200 : 422);
});

/**
 * POST /admin/crypto/rescue-backfill: closes the SECOND wrapped envelope of the DEKs created before migration 0045,
 * and re-wraps those still pointing to an old rescue public key (changing the rescue key means running this again).
 *
 *  Reads and rewrites `content_keys`, never touches content. In batches: repeat until `remaining` reaches zero. 422
 *  when the rescue key is missing or has a mismatched fingerprint: wrapping DEKs with a public key the vault does
 *  not hold is worse than not wrapping them, because it looks done.
 */
adminCryptoRoutes.post("/rescue-backfill", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  const result = await backfillRescueWraps(c.env.DB, c.env);
  return c.json(result, result.ok ? 200 : 422);
});

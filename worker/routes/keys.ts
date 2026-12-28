// worker/routes/keys.ts: cloakroom for the KEYS of encryption at rest (phase 1, migrations/0019).
//
// The worker NEVER decrypts anything and never sees the master key in plaintext: it keeps two envelopes (the MK
// wrapped with the password and with the recovery code) and the scope keys wrapped with the MK. Every query is
// scoped by user_id (CONTRACTS §9): no route reads another account's key.
//
// PUT is idempotent (upsert): re-wrapping on password change or generating a new recovery code overwrites the
// envelope, never accumulates. The account state ('off' → 'migrating' → 'on') moves through PUT /state and only
// advances under the client's control, which is the one that knows whether the round trip closed.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { putUserKeysSchema, putEncStateSchema, putContentKeySchema } from "../../shared/schemas";

export const keyRoutes = new Hono<AppBindings>();

interface UserKeysRow {
  mk_wrapped_pw: string;
  mk_wrapped_rc: string;
  enc_state: string;
  key_version: number;
}
interface ContentKeyRow {
  scope: string;
  wrapped_key: string;
}

/**
 * GET /keys: what THIS account needs to open its own content. An account without encryption answers 'off' with null
 * envelopes (the client decides whether to offer enabling it), never 404, which would make the client treat the
 * absence of encryption as an error.
 */
keyRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const keys = await c.env.DB.prepare(
    "SELECT mk_wrapped_pw, mk_wrapped_rc, enc_state, key_version FROM user_keys WHERE user_id = ?1",
  )
    .bind(userId)
    .first<UserKeysRow>();
  const scopes = await c.env.DB.prepare("SELECT scope, wrapped_key FROM content_keys WHERE user_id = ?1")
    .bind(userId)
    .all<ContentKeyRow>();
  return c.json({
    keys: keys
      ? {
          mk_wrapped_pw: keys.mk_wrapped_pw,
          mk_wrapped_rc: keys.mk_wrapped_rc,
          enc_state: keys.enc_state,
          key_version: keys.key_version,
        }
      : { mk_wrapped_pw: null, mk_wrapped_rc: null, enc_state: "off", key_version: 1 },
    scopes: Object.fromEntries((scopes.results ?? []).map((r) => [r.scope, r.wrapped_key])),
  });
});

/**
 * PUT /keys: writes/re-wraps BOTH MK envelopes at once. Always as a pair: a single envelope would leave the account
 * with a recovery path pointing to an MK that does not exist.
 */
keyRoutes.put("/", zValidator("json", putUserKeysSchema), async (c) => {
  const userId = c.var.userId;
  const { mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");
  await c.env.DB.prepare(
    `INSERT INTO user_keys (user_id, mk_wrapped_pw, mk_wrapped_rc) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET mk_wrapped_pw = ?2, mk_wrapped_rc = ?3, updated_at = datetime('now')`,
  )
    .bind(userId, mk_wrapped_pw, mk_wrapped_rc)
    .run();
  return c.json({ ok: true });
});

// Strict state machine order. A transition is only accepted if it STAYS (idempotent, resending the same state is
// never an error) or moves ONE step forward: never skips a step or goes back.
const ENC_STATE_ORDER = ["off", "migrating", "on"] as const;

/**
 * PUT /keys/state: 'off' → 'migrating' → 'on'. Refuses to turn encryption on ('on'/'migrating') without a saved
 * envelope: it would lock the account with a key nobody has.
 *
 *  Failure #11: two tabs migrating at once. The underlying guard is the hash CAS in /writing/enc/commit (failure
 *  #10), but jumping 'off' → 'migrating' straight from 'on', or 'migrating' coming from 'on', would reopen a
 *  migration over content that is already encrypted-only. So the transition itself is also locked here, not only in
 *  the UI (which can lie). Skipping 'migrating' entirely ('off' → 'on' directly) has the same problem from another
 *  angle: it would declare "encrypted only" without the client ever having run the encrypt+verify+commit pipeline.
 */
keyRoutes.put("/state", zValidator("json", putEncStateSchema), async (c) => {
  const userId = c.var.userId;
  const { enc_state } = c.req.valid("json");
  const row = await c.env.DB.prepare("SELECT enc_state FROM user_keys WHERE user_id = ?1")
    .bind(userId)
    .first<{ enc_state: string }>();
  if (!row) {
    if (enc_state === "off") return c.json({ ok: true, enc_state: "off" });
    return c.json({ error: "no_keys" }, 422);
  }

  const fromIdx = ENC_STATE_ORDER.indexOf(row.enc_state as (typeof ENC_STATE_ORDER)[number]);
  const toIdx = ENC_STATE_ORDER.indexOf(enc_state);
  const isNoop = enc_state === row.enc_state;
  const isForwardStep = fromIdx >= 0 && toIdx === fromIdx + 1;
  if (!isNoop && !isForwardStep) {
    return c.json({ error: "invalid_state_transition" }, 422);
  }

  await c.env.DB.prepare("UPDATE user_keys SET enc_state = ?2, updated_at = datetime('now') WHERE user_id = ?1")
    .bind(userId, enc_state)
    .run();
  return c.json({ ok: true, enc_state });
});

/**
 * PUT /keys/scope: the key of one scope ('notes' in phase 1; future 'source:<id>'), wrapped with the MK. Idempotent
 * per (user_id, scope): changing the password re-wraps only the MK, and content is never re-encrypted.
 *
 *  Two 422 refusals (failures #6 and #8, an invariant enforced HERE, not only in the UI, because the UI can lie):
 *   • demo account (`is_demo=1`): encrypting would break the demo clone. Scott needs to stay in plaintext so any
 *     visitor can clone the example routine.
 *   • 'source:<id>' scope of a source with ANY row in `source_members`: v1 does not know how to deliver the scope
 *     key to the guest (that is D3 of the checklist: URL fragment, a future PR). Encrypting a shared source today
 *     would lock the other members out.
 */
keyRoutes.put("/scope", zValidator("json", putContentKeySchema), async (c) => {
  const userId = c.var.userId;
  const { scope, wrapped_key } = c.req.valid("json");

  const user = await c.env.DB.prepare("SELECT is_demo FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ is_demo: number }>();
  if (user?.is_demo === 1) return c.json({ error: "demo_account" }, 422);

  const sourceScope = /^source:(.+)$/.exec(scope);
  if (sourceScope) {
    const sourceId = sourceScope[1];
    const hasMembers = await c.env.DB.prepare("SELECT 1 FROM source_members WHERE source_id = ?1 LIMIT 1")
      .bind(sourceId)
      .first();
    if (hasMembers) return c.json({ error: "shared_not_supported" }, 422);
  }

  await c.env.DB.prepare(
    `INSERT INTO content_keys (id, user_id, scope, wrapped_key) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id, scope) DO UPDATE SET wrapped_key = ?4`,
  )
    .bind(crypto.randomUUID(), userId, scope, wrapped_key)
    .run();
  return c.json({ ok: true });
});

// worker/routes/authReset.ts: password reset by email (mounted at /api/auth/reset).
//
// Two steps, both public (whoever forgot the password has no session) and rate limited:
//   request → opaque 30-min token by email; D1 only stores the SHA-256 (auth_tokens).
//   confirm → replaces the identity secret, marks the token used and KILLS all sessions.
//
// ANTI-ENUMERATION (same spirit as the login DUMMY): request ALWAYS responds 200 {ok:true}, whether the email
// exists or not, and the variable work (token + email) runs via waitUntil, AFTER the response, so latency does not
// reveal who has an account.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { resetRequestSchema, resetConfirmSchema, resetKeysSchema } from "../../shared/schemas";
import type { AppBindings, Env } from "../env";
import { hashPassword } from "../auth/password";
import { hashToken } from "../auth/session";
import { sendEmail, resetEmail, resetCodeEmail } from "../lib/email";
import { resetCodeKeysSchema, resetCodeConfirmSchema } from "../../shared/schemas";
import { accountLockKey, afterResponse, hashAuthCode, issueAuthCode, recordAttempt } from "../auth/codes";
import { startSession } from "../auth/session";
import type { Context } from "hono";

export const authResetRoutes = new Hono<AppBindings>();

const TOKEN_TTL_MS = 30 * 60 * 1000; // 30min: enough to open the email, short for a leak
const RESEND_COOLDOWN_MS = 2 * 60 * 1000;

/** Generates a token + persists the hash + sends the link. Runs OUTSIDE the response cycle (waitUntil). */
async function issueResetToken(env: Env, userId: string, email: string, locale?: string | null): Promise<void> {
  // opaque token in the same format as the session (session.ts): 2×randomUUID, unpredictable.
  const now = Date.now();
  // One link per account every RESEND_COOLDOWN_MS, however many IPs the request comes from: without this, the
  // public route becomes an email cannon against someone's inbox. The route response does not change.
  const recent = await env.DB.prepare(
    "SELECT 1 FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset' AND created_at > ?2",
  )
    .bind(userId, now - RESEND_COOLDOWN_MS)
    .first();
  if (recent) return;
  const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");

  await env.DB.batch([
    // a new request invalidates the previous ones: only the LAST link sent works.
    env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'").bind(userId),
    env.DB.prepare(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES (?1, ?2, 'reset', ?3, ?4, ?5)`,
    ).bind(crypto.randomUUID(), userId, await hashToken(token), now + TOKEN_TTL_MS, now),
  ]);

  const base = env.APP_URL ?? "http://localhost:8787";
  const link = `${base}/reset-password#token=${token}`;
  // Subject and body in the user's language (users.locale); pt fallback built into the template.
  await sendEmail(env, {
    to: email,
    ...resetEmail(link, locale),
  });
}

// POST /request {email}: ALWAYS a uniform response (anti-enumeration).
authResetRoutes.post("/request", zValidator("json", resetRequestSchema), async (c) => {
  const { email } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();

  // JOIN users in the SAME SELECT to bring the locale along (no extra query): the email goes out in the user's
  // language. The query runs whether the account exists or not, so timing does not change (anti-enum).
  const ident = await c.env.DB.prepare(
    `SELECT ai.user_id, u.locale
     FROM auth_identities ai
     JOIN users u ON u.id = ai.user_id
     WHERE ai.provider = 'password' AND ai.provider_uid = ?1`,
  )
    .bind(normEmail)
    .first<{ user_id: string; locale: string }>();

  if (ident) {
    // waitUntil: the isolate stays alive to finish the work after the 200: the response takes the same time with or
    // without an account. An email failure goes to the log, never to the client.
    c.executionCtx.waitUntil(issueResetToken(c.env, ident.user_id, normEmail, ident.locale));
  }

  return c.json({ ok: true });
});

// POST /keys {token}: the step between the 422 keys_rewrap_required and resending /confirm. The person has no
// session in this flow (forgot the password): the link TOKEN, still alive, is the credential. Returns ONLY the
// mk_wrapped_rc envelope: a useless blob without the recovery code in hand (the worker never sees the MK in
// plaintext). Does NOT consume the token: /confirm consumes it at the end of the flow; asking for the envelope here
// must not spend the person's only attempt.
authResetRoutes.post("/keys", zValidator("json", resetKeysSchema), async (c) => {
  const { token } = c.req.valid("json");

  const row = await c.env.DB.prepare(
    "SELECT user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ?1 AND purpose = 'reset'",
  )
    .bind(await hashToken(token))
    .first<{ user_id: string; expires_at: number; used_at: number | null }>();
  // Same generic error as /confirm (nonexistent/expired/used): does not help probing tokens.
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    return c.json({ error: "invalid_token" }, 422);
  }

  const keys = await c.env.DB.prepare("SELECT mk_wrapped_rc FROM user_keys WHERE user_id = ?1")
    .bind(row.user_id)
    .first<{ mk_wrapped_rc: string }>();
  // Only gets here from a 422 keys_rewrap_required (the account HAS a key), but if through some race the account no
  // longer has `user_keys`, return a named error instead of mk_wrapped_rc undefined.
  if (!keys) return c.json({ error: "no_keys" }, 422);

  return c.json({ mk_wrapped_rc: keys.mk_wrapped_rc });
});

// POST /confirm {token, password}: validates hash + expiry + unused and changes the password.
//
// Encryption at rest (catastrophic failure #2, same risk as the logged-in password change): here the person does
// not have the old password (this is the "forgot" flow), so the CLIENT unlocks the old MK with the RECOVERY CODE
// and sends the new envelope (wrapped with the new password) along. The guard below runs BEFORE consuming the
// token, on purpose: if the account has a key and the envelope did not come, the token stays VALID (not burned for
// nothing) and the person can try again as soon as they have the recovery code in hand, without requesting another
// email.
authResetRoutes.post("/confirm", zValidator("json", resetConfirmSchema), async (c) => {
  const { token, password, mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");

  const row = await c.env.DB.prepare(
    "SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ?1 AND purpose = 'reset'",
  )
    .bind(await hashToken(token))
    .first<{ id: string; user_id: string; expires_at: number; used_at: number | null }>();

  // A single generic error for the three cases (nonexistent/expired/used): detail does not help the link owner and
  // does help whoever is probing tokens.
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    return c.json({ error: "invalid_token" }, 422);
  }

  const hasKeys = await c.env.DB.prepare("SELECT 1 FROM user_keys WHERE user_id = ?1").bind(row.user_id).first();
  if (hasKeys && !mk_wrapped_pw) {
    return c.json({ error: "keys_rewrap_required" }, 422);
  }

  // ATOMIC CONSUMPTION (anti-TOCTOU): two simultaneous confirmations with the same token would both pass the check
  // above; the conditional UPDATE guarantees ONE winner; the loser sees changes=0 and gets the same invalid_token.
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) {
    return c.json({ error: "invalid_token" }, 422);
  }

  const secret = await hashPassword(password);
  const batch = [
    c.env.DB.prepare("UPDATE auth_identities SET secret = ?1 WHERE user_id = ?2 AND provider = 'password'").bind(
      secret,
      row.user_id,
    ),
    // password changed = possibly compromised account → EVERY old session falls; whoever has the new password signs
    // in again. (Includes the session of whoever changed it: logging in right after is expected.)
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(row.user_id),
  ];
  // Same atomicity as the logged-in password change: new password and new envelope in the SAME batch.
  if (mk_wrapped_pw) {
    if (mk_wrapped_rc) {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, mk_wrapped_rc = ?2, updated_at = datetime('now') WHERE user_id = ?3",
        ).bind(mk_wrapped_pw, mk_wrapped_rc, row.user_id),
      );
    } else {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, updated_at = datetime('now') WHERE user_id = ?2",
        ).bind(mk_wrapped_pw, row.user_id),
      );
    }
  }
  await c.env.DB.batch(batch);

  return c.json({ ok: true });
});

// --- RESET BY CODE (app, #82) ---
// In the app the link becomes a six-digit code, with the same validity and resend values as sign-up
// (shared/authCodes.ts). The link routes above stay the same for the web.
//
// The code is only valid together with the email: the lookup is always by account + purpose + hash, and guesses are
// counted per email BEFORE comparing (the same pattern as /verify/signup/confirm). That is why it does not reuse
// the 'reset' purpose, whose routes look up by hash alone.
//
// Google/Apple-only account (including those who signed in with Apple on Android): the code proves ownership of the
// email the provider confirmed, the same guarantee as reset by link, and /code/confirm creates the password
// identity. From then on the person can also sign in with email and password.

const RESET_CODE_GUESSES = 5;
const RESET_CODE_WINDOW_MS = 15 * 60 * 1000;

type ResetAccount = { user_id: string; locale: string | null; has_password: number };

/** The account for this email: the password identity first; otherwise the Google/Apple one with the email. */
function findResetAccount(db: Env["DB"], email: string) {
  return db
    .prepare(
      `SELECT ai.user_id, u.locale,
            EXISTS(SELECT 1 FROM auth_identities p WHERE p.user_id = ai.user_id AND p.provider = 'password') AS has_password
     FROM auth_identities ai JOIN users u ON u.id = ai.user_id
     WHERE LOWER(COALESCE(ai.email, ai.provider_uid)) = ?1
     ORDER BY CASE ai.provider WHEN 'password' THEN 0 ELSE 1 END
     LIMIT 1`,
    )
    .bind(email)
    .first<ResetAccount>();
}

type CheckedCode =
  | { ok: true; account: ResetAccount; tokenId: string; riskKey: string }
  | { ok: false; error: "invalid_code" | "rate_limited"; status: 422 | 429 };

async function checkResetCode(env: Env, email: string, code: string): Promise<CheckedCode> {
  const now = Date.now();
  const riskKey = await hashToken(`reset-code\n${email}`);
  const attempt = await recordAttempt(env.DB, riskKey, now, RESET_CODE_WINDOW_MS);
  const account = await findResetAccount(env.DB, email);
  const burn = async () => {
    if (account)
      await env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset_code'")
        .bind(account.user_id)
        .run();
  };
  if (attempt > RESET_CODE_GUESSES) {
    await burn();
    return { ok: false, error: "rate_limited", status: 429 };
  }
  const row =
    account &&
    (await env.DB.prepare(
      "SELECT id, expires_at, used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset_code' AND token_hash = ?2",
    )
      .bind(account.user_id, await hashAuthCode("reset_code", account.user_id, code))
      .first<{ id: string; expires_at: number; used_at: number | null }>());
  if (!account || !row || row.used_at !== null || row.expires_at <= now) {
    if (attempt >= RESET_CODE_GUESSES) await burn();
    return { ok: false, error: "invalid_code", status: 422 };
  }
  return { ok: true, account, tokenId: row.id, riskKey };
}

const codeFailure = (c: Context<AppBindings>, checked: Extract<CheckedCode, { ok: false }>) =>
  c.json({ error: checked.error }, checked.status);

// POST /code/request {email}: always 200; the variable work runs after the response.
authResetRoutes.post("/code/request", zValidator("json", resetRequestSchema), async (c) => {
  const normEmail = c.req.valid("json").email.trim().toLowerCase();
  const account = await findResetAccount(c.env.DB, normEmail);
  if (account) {
    afterResponse(
      c,
      issueAuthCode(c.env, "reset_code", account.user_id, normEmail, (code) => resetCodeEmail(code, account.locale)),
    );
  }
  return c.json({ ok: true });
});

// POST /code/keys {email, code}: checks the code WITHOUT consuming it and says whether the account has a master key
// (mk_wrapped_rc, only opens with the recovery code) or not (null). The app uses this to know which warning to show
// before confirming.
authResetRoutes.post("/code/keys", zValidator("json", resetCodeKeysSchema), async (c) => {
  const { email, code } = c.req.valid("json");
  const checked = await checkResetCode(c.env, email.trim().toLowerCase(), code);
  if (!checked.ok) return codeFailure(c, checked);
  const keys = await c.env.DB.prepare("SELECT mk_wrapped_rc FROM user_keys WHERE user_id = ?1")
    .bind(checked.account.user_id)
    .first<{ mk_wrapped_rc: string }>();
  return c.json({ mk_wrapped_rc: keys?.mk_wrapped_rc ?? null });
});

// POST /code/confirm {email, code, password, mk_wrapped_pw?, mk_wrapped_rc?}: the same semantics as the link
// /confirm: keys_rewrap_required before consuming, atomic consumption, all sessions fall and user_keys is rewritten
// in the same batch. At the end it opens a new session for this device only.
authResetRoutes.post("/code/confirm", zValidator("json", resetCodeConfirmSchema), async (c) => {
  const { email, code, password, mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const checked = await checkResetCode(c.env, normEmail, code);
  if (!checked.ok) return codeFailure(c, checked);
  const userId = checked.account.user_id;

  const hasKeys = await c.env.DB.prepare("SELECT 1 FROM user_keys WHERE user_id = ?1").bind(userId).first();
  if (hasKeys && !mk_wrapped_pw) return c.json({ error: "keys_rewrap_required" }, 422);

  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), checked.tokenId)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_code" }, 422);

  const secret = await hashPassword(password);
  const db = c.env.DB;
  const batch = [
    checked.account.has_password
      ? db
          .prepare("UPDATE auth_identities SET secret = ?1 WHERE user_id = ?2 AND provider = 'password'")
          .bind(secret, userId)
      : db
          .prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret, email)
         VALUES (?1, ?2, 'password', ?3, ?4, ?3)`,
          )
          .bind(crypto.randomUUID(), userId, normEmail, secret),
    // The code arrived by email: it counts as confirmation for anyone who had not confirmed yet.
    db
      .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1")
      .bind(userId),
    db.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId),
    // A new password lifts the sign-in pause caused by wrong passwords and resets the guesses for this code.
    db
      .prepare("DELETE FROM auth_login_risk WHERE risk_key IN (?1, ?2)")
      .bind(checked.riskKey, await accountLockKey(normEmail)),
  ];
  if (mk_wrapped_pw) {
    batch.push(
      mk_wrapped_rc
        ? db
            .prepare(
              "UPDATE user_keys SET mk_wrapped_pw = ?1, mk_wrapped_rc = ?2, updated_at = datetime('now') WHERE user_id = ?3",
            )
            .bind(mk_wrapped_pw, mk_wrapped_rc, userId)
        : db
            .prepare("UPDATE user_keys SET mk_wrapped_pw = ?1, updated_at = datetime('now') WHERE user_id = ?2")
            .bind(mk_wrapped_pw, userId),
    );
  }
  await db.batch(batch);
  await startSession(c, userId);
  return c.json({ ok: true });
});

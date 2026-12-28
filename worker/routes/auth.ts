import { acquireBillingLock, closeBillingAccount } from "../lib/billingLifecycle";
import { ensurePriceCountry, ipCountry } from "../lib/priceCountry";
// worker/routes/auth.ts: MVP auth: register/login by password, D1 session, /me, logout. provider='password' in
// auth_identities; OAuth/passkey come later without a migration (the schema is ready).

import { Hono } from "hono";
import { exportAssistant, removeAssistantFiles } from "../assistant/privacy";
import { zValidator } from "../lib/validator";
import {
  loginSchema,
  googleLoginSchema,
  appleLoginSchema,
  appleLinkSchema,
  registerSchema,
  updateMeSchema,
  deviceContextSchema,
  accountProgressSchema,
  HINT_KEY_PATTERN,
  changePasswordSchema,
  deleteAccountSchema,
  verifyConfirmSchema,
  signupVerifyConfirmSchema,
  unlockRequestSchema,
} from "../../shared/schemas";
import { accountLockKey, afterResponse, hashAuthCode, issueAuthCode, recordAttempt } from "../auth/codes";
import type { AppBindings, Env } from "../env";
import { hashPassword, verifyPassword, needsRehash, DUMMY_SECRET } from "../auth/password";
import { startSession, endSession, resolveUserId, currentSessionId, hashToken } from "../auth/session";
import { verifyTurnstile } from "../lib/turnstile";
import { verifyGoogleCredential } from "../lib/googleIdentity";
import {
  APPLE_BUNDLE_ID,
  appleAuthorizeUrl,
  appleRedirectUri,
  exchangeAppleCode,
  revokeAppleToken,
  sha256Hex,
  verifyAppleIdentityToken,
  type AppleIdentity,
} from "../lib/appleIdentity";
import { openSecret, sealSecret } from "../lib/secretEnvelope";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";
import { sendEmail, verifyEmail, verifySignupEmail, unlockEmail, existingAccountEmail } from "../lib/email";
import { decryptRowsForExport } from "../lib/exportCrypto";
import { getOrCreateDek } from "../lib/contentCrypto";
import { isPremiumTheme, PREMIUM_THEMES } from "../../shared/themes";
import { updateAccountPreferences } from "../account/preferences";
import { markInternalByDomain } from "../lib/internalAccounts";
import { RETIRED_SOURCE_TYPES } from "../../shared/retiredTools";
import { planSql } from "../lib/entitlements";
import { dailyOpenStatement, recordDailyOpen, recordFirstOpenOfDay } from "../lib/productMetrics";
import { decorateSourceConfigForClient, type SectionLabelsRow, type PlannerTextRow } from "../lib/sourceCrypto";

export const authRoutes = new Hono<AppBindings>();

interface UserRow {
  id: string;
  display_name: string | null;
  avatar: string | null;
  email: string | null; // provider_uid of the 'password' identity (JOIN): does NOT live in users
  locale: string;
  theme: string;
  color_mode: string;
  plan: string;
  role: string;
  is_demo: number;
  email_verified_at: string | null;
  active_scenario_id: string | null;
  currency: string | null; // display ISO-4217 (AJ1); null = legacy 'BRL'
  region: string | null;
  price_country: string | null;
  time_zone: string | null;
  week_start: number | null;
  hour_cycle: string;
  date_format: string;
  has_password: number;
  created_at: string;
  onboarded_at: string | null;
  hints_seen: string | null;
  product_metrics_enabled: number;
  rhythm_progress_hidden: number;
  rhythm_celebrations_hidden: number;
  friends_hidden: number;
  nudge_push_off: number;
}

// The email lives in the identity, not in users. Password keeps the email in provider_uid for compatibility; OAuth
// stores the `sub` in provider_uid and the verified email in the email column.
const USER_SELECT = `
  SELECT u.id, u.display_name, u.avatar, u.locale, u.theme, u.color_mode,
         -- O plano sai da mesma fonte do /billing/status (planSql, worker/lib/entitlements.ts).
         CASE WHEN ${planSql("u")} THEN 'paid' WHEN u.plan = 'paid' THEN 'free' ELSE u.plan END AS plan,
         u.role, u.is_demo,
         u.email_verified_at, u.active_scenario_id, u.currency, u.created_at,
         u.onboarded_at, u.hints_seen,
         u.product_metrics_enabled, u.rhythm_progress_hidden, u.rhythm_celebrations_hidden, u.friends_hidden, u.nudge_push_off,
         u.region, u.price_country, u.time_zone, u.week_start, u.hour_cycle, u.date_format,
         COALESCE(
           (SELECT p.provider_uid FROM auth_identities p
            WHERE p.user_id = u.id AND p.provider = 'password' LIMIT 1),
           (SELECT o.email FROM auth_identities o
            WHERE o.user_id = u.id AND o.email IS NOT NULL ORDER BY o.created_at LIMIT 1)
         ) AS email,
         EXISTS(SELECT 1 FROM auth_identities hp
                WHERE hp.user_id = u.id AND hp.provider = 'password' AND hp.secret IS NOT NULL) AS has_password
  FROM users u
  WHERE u.id = ?1`;

const fetchUser = (db: Env["DB"], userId: string) => db.prepare(USER_SELECT).bind(userId).first<UserRow>();

const parseHintsSeen = (raw: string | null): string[] => {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value)
      ? value.filter((key): key is string => typeof key === "string" && HINT_KEY_PATTERN.test(key))
      : [];
  } catch {
    return [];
  }
};

const publicUser = (u: UserRow, themeClaims: string[]) => ({
  id: u.id,
  display_name: u.display_name,
  avatar: u.avatar ?? null,
  email: u.email, // primary identity in the client (Settings → Account); NEVER exposed between members
  email_verified: u.email_verified_at != null,
  has_password: u.has_password === 1,
  locale: u.locale,
  region: u.region ?? null,
  // Pricing country (#67): only the Plan reads it; the device does not rewrite it.
  price_country: u.price_country ?? null,
  time_zone: u.time_zone ?? null,
  week_start: u.week_start ?? null,
  hour_cycle: u.hour_cycle,
  date_format: u.date_format,
  theme: u.theme,
  color_mode: u.color_mode,
  plan: u.plan,
  role: u.role === "mod" ? "mod" : "user",
  is_demo: u.is_demo === 1,
  active_scenario_id: u.active_scenario_id ?? null,
  currency: u.currency ?? null, // null = legacy 'BRL'; the client applies the default in the mask
  theme_claims: themeClaims, // unlocked themes (N23): the future paywall front end reads them from here
  // When the account was born: account age comes from HERE, never from inferring "does it have sources already?"
  // (someone who accepts an invitation reaches first access WITH content and is not a veteran).
  created_at: u.created_at,
  onboarded_at: u.onboarded_at ?? null,
  hints_seen: parseHintsSeen(u.hints_seen),
  product_metrics_enabled: u.product_metrics_enabled === 1,
  rhythm_progress_hidden: u.rhythm_progress_hidden === 1,
  rhythm_celebrations_hidden: u.rhythm_celebrations_hidden === 1,
  friends_hidden: u.friends_hidden === 1,
  nudge_push_off: u.nudge_push_off === 1,
});

// N23: THEME CLAIMS ---
// Reads the themes the account has unlocked (scoped by user_id, CONTRACTS §9). Orders by adoption (claimed_at) and
// breaks ties by theme id: deterministic when two claims fall in the same second.
const listThemeClaims = async (db: Env["DB"], userId: string): Promise<string[]> => {
  const rows = await db
    .prepare("SELECT theme FROM theme_claims WHERE user_id = ?1 ORDER BY claimed_at, theme")
    .bind(userId)
    .all<{ theme: string }>();
  return (rows.results ?? []).map((r) => r.theme);
};

// Ensures the account's CURRENT theme has a claim and returns ALL unlocked ones. INSERT OR IGNORE is idempotent on
// UNIQUE(user_id, theme): switching themes back and forth does not duplicate.
//
// 2026-09-03: ONLY A FREE THEME IS SEEDED HERE. Until this date the self-heal seeded the CURRENT theme, whatever it
// was, and that was harmless because every theme was free. With Jade/Ametista/Safira/Granada/Musgo now paid,
// keeping the old behavior would mean: subscribe for a month, stroll through the catalog and leave with a PERMANENT
// claim on everything, exactly what the product decision forbids.
//
// The acquired right of those who used Jade/Ametista BEFORE the paywall no longer depends on this path: it was
// frozen all at once in migrations/0049, auditably. What remains here is what was always true (a free theme is
// free), and access to a Premium theme now comes from the PLAN, which is temporary by nature (see canUseTheme in
// shared/themes.ts).
const claimAndListThemes = async (db: Env["DB"], userId: string, currentTheme: string): Promise<string[]> => {
  if (!isPremiumTheme(currentTheme)) {
    await db
      .prepare("INSERT OR IGNORE INTO theme_claims (id, user_id, theme) VALUES (?1, ?2, ?3)")
      .bind(crypto.randomUUID(), userId, currentTheme)
      .run();
  }
  return listThemeClaims(db, userId);
};

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24h: confirming an email is not urgent
/**
 * Sync version tables with owner_id and no FK to users (the Reading tracking one is cleared separately, in the same
 * batch). Fixed name: it goes into the SQL.
 */
const SYNC_VERSION_TABLES = [
  "task",
  "list",
  "shopping",
  "reading",
  "rhythm",
  "cycle",
  "workout",
  "academic",
  "note",
  "agenda",
  "writing",
  "organization",
].map((tool) => `${tool}_sync_versions`);

const LOGIN_RISK_TTL_MS = 15 * 60 * 1000;
const LOGIN_RISK_THRESHOLD = 2;
const SIGNUP_CODE_RISK_THRESHOLD = 5;
/** Consecutive wrong passwords for the SAME email, from any IP, until password sign-in pauses. */
const ACCOUNT_LOCK_THRESHOLD = 5;
/** How long password sign-in stays paused without the unlock code. */
const ACCOUNT_LOCK_MS = 30 * 60 * 1000;
/** Wrong passwords from a single IP, summed across all accounts, before refusing for a while. */
const LOGIN_IP_FAILURE_LIMIT = 30;
/** Sign-ups without Turnstile (native app) per IP in one hour. */
const NATIVE_REGISTER_IP_LIMIT = 10;
const NATIVE_REGISTER_WINDOW_MS = 60 * 60 * 1000;

async function loginRiskKey(email: string, ip: string | undefined): Promise<string> {
  return hashToken(`${ip ?? "unknown"}\n${email}`);
}
const loginIpKey = (ip: string | undefined) => hashToken(`login-ip\n${ip ?? "unknown"}`);
const unlockCodeRiskKey = (email: string) => hashToken(`unlock-code\n${email}`);

/**
 * The native app does not load Turnstile: it runs on localhost inside the WebView, where the site key is not valid.
 * It identifies itself with this header and is then protected by a per-IP limit, per-account lock and emailed code.
 * Without device attestation, any client can send the header: the risk was accepted (#81) and the real protection
 * is the limit plus the code. Apps 1.0.0 to 1.0.2 do not send the header and follow the previous path.
 */
const isNativeClient = (c: Context<AppBindings>) => c.req.header("X-Eutimea-Client") === "native";

/** Is password sign-in for this email paused? A nonexistent email counts the same way. */
async function accountLocked(db: Env["DB"], key: string, now: number): Promise<boolean> {
  const row = await db
    .prepare("SELECT attempts, expires_at FROM auth_login_risk WHERE risk_key = ?1")
    .bind(key)
    .first<{ attempts: number; expires_at: number }>();
  return !!row && row.expires_at > now && row.attempts >= ACCOUNT_LOCK_THRESHOLD;
}

async function loginRiskAttempts(db: Env["DB"], key: string, now: number): Promise<number> {
  const row = await db
    .prepare("SELECT attempts, expires_at FROM auth_login_risk WHERE risk_key = ?1")
    .bind(key)
    .first<{ attempts: number; expires_at: number }>();
  if (!row || row.expires_at <= now) {
    if (row) await db.prepare("DELETE FROM auth_login_risk WHERE risk_key = ?1").bind(key).run();
    return 0;
  }
  return row.attempts;
}

const recordLoginFailure = (db: Env["DB"], key: string, now: number, ttlMs = LOGIN_RISK_TTL_MS) =>
  recordAttempt(db, key, now, ttlMs);

/**
 * Issues (or reissues) the email confirmation token and sends the link. A new request invalidates the previous
 * ones. Without the EMAIL binding, sendEmail logs the link to the console (dev): the account works the same
 * (sign-up NEVER depends on this).
 */
async function issueVerifyToken(env: Env, userId: string, email: string, locale?: string | null): Promise<void> {
  const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify'").bind(userId),
    env.DB.prepare(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES (?1, ?2, 'verify', ?3, ?4, ?5)`,
    ).bind(crypto.randomUUID(), userId, await hashToken(token), now + VERIFY_TTL_MS, now),
  ]);
  const base = env.APP_URL ?? "http://localhost:8787";
  // Subject and body in the user's language (users.locale); pt fallback built into the template.
  await sendEmail(env, {
    to: email,
    ...verifyEmail(`${base}/verify-email#token=${token}`, locale),
  });
}

const issueSignupCode = (env: Env, userId: string, email: string, locale?: string | null) =>
  issueAuthCode(env, "verify_signup", userId, email, (code) => verifySignupEmail(code, locale));

const issueUnlockCode = (env: Env, userId: string, email: string, locale?: string | null, keepValid = false) =>
  issueAuthCode(env, "login_unlock", userId, email, (code) => unlockEmail(code, locale), keepValid);

/**
 * Where the confirmation email does not exist and the account is created confirmed: local dev and staging (APP_ENV
 * = "staging", no email binding). Production never lands here.
 */
function isLocalDevelopment(env: Env, requestUrl: string): boolean {
  if (env.APP_ENV === "staging") return true;
  return env.APP_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(requestUrl).hostname);
}

async function confirmDevelopmentEmail(db: Env["DB"], user: UserRow): Promise<UserRow> {
  const verifiedAt = user.email_verified_at ?? new Date().toISOString();
  await db.batch([
    db
      .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?1) WHERE id = ?2")
      .bind(verifiedAt, user.id),
    db.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify_signup'").bind(user.id),
  ]);
  return { ...user, email_verified_at: verifiedAt };
}

// Password sign-up requires a code, except on the development Worker served on loopback.
authRoutes.post("/register", zValidator("json", registerSchema), async (c) => {
  const {
    email,
    password,
    display_name,
    locale,
    region,
    time_zone,
    week_start,
    hour_cycle,
    date_format,
    turnstile_token,
  } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();

  // Captcha (Turnstile) ONLY when the secret exists in the environment: production enables it via `wrangler secret
  // put`, local dev stays frictionless. With a secret, the token is mandatory and verified server-side: the UI
  // alone decides nothing.
  if (c.env.TURNSTILE_SECRET_KEY && !turnstile_token && isNativeClient(c)) {
    // Native app: no Turnstile, with a cap on sign-ups per IP in the database itself (it applies across isolates
    // and PoPs, unlike the in-memory limiter). The emailed code remains mandatory.
    const ip = c.req.header("CF-Connecting-IP");
    const registerKey = await hashToken(`register-ip\n${ip ?? "unknown"}`);
    const count = await recordLoginFailure(c.env.DB, registerKey, Date.now(), NATIVE_REGISTER_WINDOW_MS);
    if (count > NATIVE_REGISTER_IP_LIMIT) return c.json({ error: "rate_limited" }, 429);
  } else if (c.env.TURNSTILE_SECRET_KEY) {
    const ip = c.req.header("CF-Connecting-IP");
    const human =
      !!turnstile_token &&
      (await verifyTurnstile(turnstile_token, c.env.TURNSTILE_SECRET_KEY, ip, {
        action: "register",
        hostname: new URL(c.req.url).hostname,
      }));
    if (!human) return c.json({ error: "captcha_failed" }, 422);
  }

  // Equal public response for new/existing emails. Password work runs in both branches.
  const secret = await hashPassword(password);
  const existing = await c.env.DB.prepare(
    "SELECT user_id,secret FROM auth_identities WHERE LOWER(COALESCE(email,provider_uid))=?1 LIMIT 1",
  )
    .bind(normEmail)
    .first<{ user_id: string; secret: string | null }>();
  const knownPassword = await verifyPassword(password, existing?.secret ?? DUMMY_SECRET);
  if (existing) {
    const user = await fetchUser(c.env.DB, existing.user_id);
    if (user && existing.secret && knownPassword && isLocalDevelopment(c.env, c.req.url)) {
      const verified = await confirmDevelopmentEmail(c.env.DB, user);
      await startSession(c, user.id);
      const claims = await claimAndListThemes(c.env.DB, user.id, user.theme);
      return c.json({ user: publicUser(verified, claims) }, 201);
    }
    if (user && !user.email_verified_at && existing.secret && knownPassword) {
      await issueSignupCode(c.env, existing.user_id, normEmail, user.locale);
    } else {
      await sendEmail(c.env, { to: normEmail, ...existingAccountEmail(user?.locale, c.env.APP_URL) });
    }
    return c.json({ verification_required: true }, 201);
  }
  const userId = crypto.randomUUID();
  // The NOW page starts EMPTY (decision 2026-07-07): sign-up NO longer seeds the picker pool. The person fills in
  // their own activities; the NOW page (/now) explains what it is and creates the singleton picker (empty) on the
  // 1st visit, find-or-create. Onboarding still ignores the picker (the Gate counts only type != 'picker'), so an
  // empty NOW does not change that flow.

  // The account is born WITH NO FOLDER AT ALL (decision 2026-09-02, replaces the 2026-07-03 one). Sign-up used to
  // seed Trabalho/Estudos/Saúde/Casa/Pessoal, an arbitrary taxonomy the person had to take apart before building
  // their own. A new account's Library shows the way to create the first folder; nothing is pre-decided by us. OLD
  // accounts are not touched (no migration): those folders became user data the moment they were written.

  // CRITICAL ORDER: the account MUST exist before any encryption.
  //
  // `getOrCreateDek` WRITES the account key into `content_keys`, whose user_id has an FK to `users`. While
  // encryption was off in production it returned null without writing anything, and calling it before the user
  // INSERT went unnoticed. Once encryption was on (CONTENT_KEK in production, 2026-08-01), that same path became
  // "FOREIGN KEY constraint failed" and brought down EVERY new sign-up with a 500, without anyone noticing, because
  // local dev runs without a KEK and tests created users directly in the database, never through the route.
  //
  // That is why sign-up happens in TWO batches: identity first, key afterwards.
  await c.env.DB.batch([
    c.env.DB.prepare(
      // explicit theme: the schema default ('base-dark') is a placeholder; the real theme is 'tinta' (2026-09-03,
      // the brand default, mirrors DEFAULT_THEME in src/theme/applyTheme.ts). It is FREE, which matters now that
      // paid themes exist: a new account is never born on a theme it cannot use. An existing user keeps what they
      // already chose. locale: what the client detected (browser/system); absent → 'en' (reach strategy).
      `INSERT INTO users
        (id, display_name, theme, locale, region, time_zone, week_start, hour_cycle, date_format)
       VALUES (?1, ?2, 'tinta', ?3, ?4, ?5, ?6, ?7, ?8)`,
    ).bind(
      userId,
      display_name ?? null,
      locale ?? "en",
      region ?? null,
      time_zone ?? null,
      week_start ?? null,
      hour_cycle ?? "auto",
      date_format ?? "auto",
    ),
    c.env.DB.prepare(
      "INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret, email) VALUES (?1, ?2, 'password', ?3, ?4, ?3)",
    ).bind(crypto.randomUUID(), userId, normEmail, secret),
  ]);

  // The account DEK is born HERE, explicitly. Until 2026-09-02 it came as a RIDE-ALONG: encrypting the default
  // folders called getOrCreateDek in passing. With the folders gone, the key would only be created on the first
  // content, and the "FOREIGN KEY constraint failed" 500 that already brought down EVERY new sign-up in production
  // (see the CRITICAL ORDER block above) would stop showing at sign-up only to reappear, silently, the first time
  // the person created anything. Every account is born with its own key, and a broken KEK fails loudly, at the
  // door.
  await getOrCreateDek(c.env.DB, c.env, userId);
  await markInternalByDomain(c.env, userId);

  const user = await fetchUser(c.env.DB, userId);
  // Seeds the claim of the theme the account is born with: the acquired right starts here.
  const claims = await claimAndListThemes(c.env.DB, userId, user!.theme);
  if (isLocalDevelopment(c.env, c.req.url)) {
    const verified = await confirmDevelopmentEmail(c.env.DB, user!);
    await startSession(c, userId);
    return c.json({ user: publicUser(verified, claims) }, 201);
  }
  await issueSignupCode(c.env, userId, normEmail, user!.locale);
  return c.json({ verification_required: true }, 201);
});

// Resending requires the signup password and never reveals account existence.
authRoutes.post("/verify/signup/resend", zValidator("json", loginSchema), async (c) => {
  const { email, password } = c.req.valid("json");
  const normalized = email.trim().toLowerCase();
  const identity = await c.env.DB.prepare(
    "SELECT user_id,secret FROM auth_identities WHERE provider='password' AND provider_uid=?1",
  )
    .bind(normalized)
    .first<{ user_id: string; secret: string }>();
  const valid = await verifyPassword(password, identity?.secret ?? DUMMY_SECRET);
  if (valid && identity) {
    const user = await fetchUser(c.env.DB, identity.user_id);
    if (user && !user.email_verified_at) await issueSignupCode(c.env, identity.user_id, normalized, user.locale);
  }
  return c.json({ ok: true });
});

// Login: checks the hash and opens a session. Generic message (does not leak whether the email exists).
//
// Three counters, all in auth_login_risk (they apply across isolates, unlike the in-memory limiter in index.ts):
// - email + IP: on the web, asks for Turnstile after LOGIN_RISK_THRESHOLD failures (as before);
// - email alone: on the ACCOUNT_LOCK_THRESHOLD-th failure password sign-in pauses and an unlock code goes to the
//   account email (web and app);
// - IP alone: whoever tries passwords on many emails stops at LOGIN_IP_FAILURE_LIMIT.
// The native app does not go through Turnstile (isNativeClient): it keeps the other two.
authRoutes.post("/login", zValidator("json", loginSchema), async (c) => {
  const { email, password, turnstile_token } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();
  const ip = c.req.header("CF-Connecting-IP");
  const native = isNativeClient(c);
  const [riskKey, lockKey, ipKey] = await Promise.all([
    loginRiskKey(normEmail, ip),
    accountLockKey(normEmail),
    loginIpKey(ip),
  ]);

  if ((await loginRiskAttempts(c.env.DB, ipKey, now)) >= LOGIN_IP_FAILURE_LIMIT) {
    return c.json({ error: "rate_limited" }, 429);
  }

  const ident = await c.env.DB.prepare(
    `SELECT ai.user_id, ai.secret, u.locale
     FROM auth_identities ai JOIN users u ON u.id = ai.user_id
     WHERE ai.provider = 'password' AND ai.provider_uid = ?1`,
  )
    .bind(normEmail)
    .first<{ user_id: string; secret: string | null; locale: string | null }>();

  // Sign-in paused: not even the right password gets in until the code. An email with no account pauses and
  // responds the same way. If the previous code has already expired, another one goes out (someone coming back
  // after 20 min gets a valid one).
  if (await accountLocked(c.env.DB, lockKey, now)) {
    await verifyPassword(password, DUMMY_SECRET);
    if (ident) afterResponse(c, issueUnlockCode(c.env, ident.user_id, normEmail, ident.locale, true));
    return c.json({ error: "account_locked" }, 423);
  }

  const attempts = await loginRiskAttempts(c.env.DB, riskKey, now);
  if (c.env.TURNSTILE_SECRET_KEY && !native && attempts >= LOGIN_RISK_THRESHOLD) {
    if (!turnstile_token) return c.json({ error: "captcha_required" }, 403);
    const human = await verifyTurnstile(turnstile_token, c.env.TURNSTILE_SECRET_KEY, ip, {
      action: "login",
      hostname: new URL(c.req.url).hostname,
    });
    if (!human) return c.json({ error: "captcha_failed" }, 422);
  }

  // Always runs a verify (against the real hash or the ghost one) so the existence of the email does not leak
  // through response time differences (timing enumeration).
  let ok = false;
  if (ident?.secret) {
    ok = await verifyPassword(password, ident.secret);
  } else {
    await verifyPassword(password, DUMMY_SECRET);
  }

  if (!ident?.secret || !ok) {
    const [failures, accountFailures] = await Promise.all([
      recordLoginFailure(c.env.DB, riskKey, now),
      recordLoginFailure(c.env.DB, lockKey, now),
      recordLoginFailure(c.env.DB, ipKey, now),
    ]);
    if (accountFailures >= ACCOUNT_LOCK_THRESHOLD) {
      await c.env.DB.prepare("UPDATE auth_login_risk SET expires_at = ?2 WHERE risk_key = ?1")
        .bind(lockKey, now + ACCOUNT_LOCK_MS)
        .run();
      if (ident) afterResponse(c, issueUnlockCode(c.env, ident.user_id, normEmail, ident.locale));
      return c.json({ error: "account_locked" }, 423);
    }
    if (c.env.TURNSTILE_SECRET_KEY && !native && failures >= LOGIN_RISK_THRESHOLD) {
      return c.json({ error: "captcha_required" }, 403);
    }
    return c.json({ error: "invalid_credentials" }, 401);
  }

  // Transparent upgrade: if the account still uses old parameters (e.g. 100k), rehash.
  if (needsRehash(ident.secret)) {
    await c.env.DB.prepare("UPDATE auth_identities SET secret = ?1 WHERE provider = 'password' AND provider_uid = ?2")
      .bind(await hashPassword(password), normEmail)
      .run();
  }

  // Opportunistic GC: the user's own expired sessions leave at login (1 cheap statement). Without a cron on the
  // free plan, this is the natural moment: the table does not grow forever.
  await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND expires_at <= ?2")
    .bind(ident.user_id, new Date().toISOString())
    .run();

  // The IP counter is not reset here: signing into your own account must not erase the guesses made against others.
  await c.env.DB.prepare("DELETE FROM auth_login_risk WHERE risk_key IN (?1, ?2)").bind(riskKey, lockKey).run();

  let user = await fetchUser(c.env.DB, ident.user_id);
  // The password has already been validated above. Only the loopback development environment skips email.
  if (user && !user.email_verified_at && isLocalDevelopment(c.env, c.req.url)) {
    user = await confirmDevelopmentEmail(c.env.DB, user);
  }
  // Outside local development, the correct password does not prove ownership of the address. A pending account
  // receives a new code, without a cookie, and the login screen becomes the confirmation step. Google is different
  // because the provider has already attested the email.
  if (!user?.email_verified_at) {
    await issueSignupCode(c.env, ident.user_id, normEmail, user?.locale);
    return c.json({ error: "email_verification_required" }, 403);
  }

  await startSession(c, ident.user_id);
  const claims = await claimAndListThemes(c.env.DB, ident.user_id, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

type ExternalIdentity = { provider: "google" | "apple"; sub: string; email: string | null; name: string | null };
type ExternalProfile = {
  password?: string;
  display_name?: string;
  locale?: string;
  region?: string | null;
  time_zone?: string | null;
};
type ExternalResult = { userId: string } | { error: string; status: 401 | 409 };

/**
 * Google and Apple: the provider's `sub` is the identity, never the email. A new address creates the account; an
 * address that already has a password account only links after checking that password (the provider never takes
 * over an account by email on its own); another provider's address is a conflict.
 */
async function signInExternal(env: Env, identity: ExternalIdentity, profile: ExternalProfile): Promise<ExternalResult> {
  const db = env.DB;
  const found = await db
    .prepare("SELECT user_id FROM auth_identities WHERE provider = ?1 AND provider_uid = ?2")
    .bind(identity.provider, identity.sub)
    .first<{ user_id: string }>();
  let userId = found?.user_id;

  if (!userId) {
    const sameEmail = identity.email
      ? await db
          .prepare(
            `SELECT user_id, provider, secret
       FROM auth_identities
       WHERE LOWER(COALESCE(email, provider_uid)) = ?1
       ORDER BY CASE provider WHEN 'password' THEN 0 ELSE 1 END
       LIMIT 1`,
          )
          .bind(identity.email)
          .first<{ user_id: string; provider: string; secret: string | null }>()
      : null;

    if (sameEmail) {
      if (sameEmail.provider !== "password" || !sameEmail.secret) {
        return { error: `${identity.provider}_account_conflict`, status: 409 };
      }
      if (!profile.password) return { error: `${identity.provider}_link_password_required`, status: 409 };
      if (!(await verifyPassword(profile.password, sameEmail.secret))) {
        return { error: "invalid_credentials", status: 401 };
      }
      await db.batch([
        db
          .prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_uid, email)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .bind(crypto.randomUUID(), sameEmail.user_id, identity.provider, identity.sub, identity.email),
        db
          .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1")
          .bind(sameEmail.user_id),
      ]);
      userId = sameEmail.user_id;
    } else {
      userId = crypto.randomUUID();
      // No default folders, same as /register above (2026-09-02).
      await db.batch([
        db
          .prepare(
            // explicit theme: the schema default is a placeholder; the real one is 'tinta' (mirrors /register).
            `INSERT INTO users
            (id, display_name, theme, locale, region, time_zone, email_verified_at)
           VALUES (?1, ?2, 'tinta', ?3, ?4, ?5, datetime('now'))`,
          )
          .bind(
            userId,
            identity.name ?? profile.display_name ?? null,
            profile.locale ?? "en",
            profile.region ?? null,
            profile.time_zone ?? null,
          ),
        db
          .prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_uid, email)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .bind(crypto.randomUUID(), userId, identity.provider, identity.sub, identity.email),
      ]);
      await getOrCreateDek(db, env, userId); // same guarantee as /register
    }
  }

  // Signing in through the provider IS the email confirmation: Google and Apple only return addresses they have
  // verified themselves. The two CREATION paths above already record this; this line covers the third: someone who
  // already had the identity from before and still lacked the mark. It lives in login (not in a migration) because
  // it fixes itself the first time the person signs in, without touching accounts that never came back. COALESCE
  // preserves the original date of those already confirmed.
  await db
    .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1")
    .bind(userId)
    .run();
  await markInternalByDomain(env, userId);
  return { userId };
}

async function finishExternal(c: Context<AppBindings>, userId: string, failure: string) {
  await startSession(c, userId);
  const user = await fetchUser(c.env.DB, userId);
  if (!user) return c.json({ error: failure }, 401);
  const claims = await claimAndListThemes(c.env.DB, userId, user.theme);
  return c.json({ user: publicUser(user, claims) });
}

// Google Identity Services: the browser delivers an ID token; the Worker validates audience, issuer, expiry and
// verified email. An existing account only links after checking the password.
authRoutes.post("/google", zValidator("json", googleLoginSchema), async (c) => {
  const body = c.req.valid("json");
  const google = await verifyGoogleCredential(c.env, body.credential);
  if (!google) return c.json({ error: "invalid_google_credential" }, 401);
  const result = await signInExternal(
    c.env,
    { provider: "google", sub: google.sub, email: google.email, name: google.name },
    body,
  );
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return finishExternal(c, result.userId, "invalid_google_credential");
});

// --- Sign in with Apple ---------------------------------------------------------------------

/** Keeps Apple's refresh token, sealed, only to revoke it when the account is deleted. */
async function keepAppleToken(env: Env, userId: string, apple: AppleIdentity, code: string, redirectUri?: string) {
  if (!env.GOOGLE_TOKEN_KEK) return;
  const refresh = await exchangeAppleCode(env, code, apple.audience, redirectUri);
  if (!refresh) return;
  await env.DB.prepare(
    `INSERT INTO apple_tokens (user_id, client_id, sub, envelope) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id, client_id) DO UPDATE SET sub = excluded.sub, envelope = excluded.envelope, updated_at = datetime('now')`,
  )
    .bind(userId, apple.audience, apple.sub, await sealSecret(refresh, env.GOOGLE_TOKEN_KEK))
    .run();
}

/** Account deletion: Apple drops this app's grant (App Review 5.1.1(v)). A failure is logged and
 *  does not keep the account alive; the person can still remove eutimea in their Apple ID. */
async function revokeAppleTokens(env: Env, userId: string) {
  if (!env.GOOGLE_TOKEN_KEK) return;
  const rows = await env.DB.prepare("SELECT client_id, envelope FROM apple_tokens WHERE user_id = ?1")
    .bind(userId)
    .all<{ client_id: string; envelope: string }>();
  for (const row of rows.results ?? []) {
    try {
      if (!(await revokeAppleToken(env, await openSecret(row.envelope, env.GOOGLE_TOKEN_KEK), row.client_id)))
        console.error("apple_revoke_failed");
    } catch (error) {
      console.error("apple_revoke_failed", error);
    }
  }
}

// iOS: Apple's native sheet delivers the identity token (audience = bundle id) and the raw nonce.
authRoutes.post("/apple", zValidator("json", appleLoginSchema), async (c) => {
  const body = c.req.valid("json");
  const apple = await verifyAppleIdentityToken(body.identity_token, body.nonce, [APPLE_BUNDLE_ID]);
  if (!apple) return c.json({ error: "invalid_apple_credential" }, 401);
  const result = await signInExternal(
    c.env,
    { provider: "apple", sub: apple.sub, email: apple.email, name: body.display_name ?? null },
    body,
  );
  if ("error" in result) return c.json({ error: result.error }, result.status);
  if (body.authorization_code) await keepAppleToken(c.env, result.userId, apple, body.authorization_code);
  return finishExternal(c, result.userId, "invalid_apple_credential");
});

// Web (and the Android app's browser): round trip through Apple, which responds with form_post.
const APPLE_STATE = "eut_apple_state";
const APPLE_LINK = "eut_apple_link";
const APPLE_COOKIE_PATH = "/api/auth/apple";
type ApplePending = { state: string; nonce: string; next: string; locale?: string; region?: string; tz?: string };

/** Only a path of this site: never another origin, never a protocol-relative URL. */
function safeNext(value: string | undefined): string {
  return value && /^\/(?![/\\])[\x21-\x7e]{0,500}$/.test(value) ? value : "/";
}

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
const encodeState = (value: ApplePending) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function decodeState(value: string | undefined): ApplePending | null {
  if (!value) return null;
  try {
    const text = atob(
      value
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .padEnd(Math.ceil(value.length / 4) * 4, "="),
    );
    const parsed = JSON.parse(text) as ApplePending;
    return typeof parsed.state === "string" && typeof parsed.nonce === "string"
      ? { ...parsed, next: safeNext(parsed.next) }
      : null;
  } catch {
    return null;
  }
}

authRoutes.get("/apple/start", async (c) => {
  const pending: ApplePending = {
    state: randomHex(16),
    nonce: randomHex(32),
    next: safeNext(c.req.query("next")),
    locale: c.req.query("locale")?.slice(0, 2),
    region: c.req.query("region")?.slice(0, 8),
    tz: c.req.query("tz")?.slice(0, 64),
  };
  const url = appleAuthorizeUrl(c.env, pending.state, await sha256Hex(pending.nonce));
  if (!url) return c.redirect("/login?apple=unavailable", 302);
  // The return is a POST coming from appleid.apple.com: the cookie needs SameSite=None.
  setCookie(c, APPLE_STATE, encodeState(pending), {
    httpOnly: true,
    secure: true,
    sameSite: "None",
    path: APPLE_COOKIE_PATH,
    maxAge: 600,
  });
  return c.redirect(url, 302);
});

// No Origin check (index.ts): what guarantees the return is the state in the cookie, the nonce inside the identity
// token and Apple's signature on it.
authRoutes.post("/apple/callback", async (c) => {
  const form = await c.req.parseBody();
  const pending = decodeState(getCookie(c, APPLE_STATE));
  deleteCookie(c, APPLE_STATE, { path: APPLE_COOKIE_PATH, secure: true, sameSite: "None" });
  if (!pending || form.state !== pending.state) return c.redirect("/login?apple=failed", 303);
  if (typeof form.error === "string") return c.redirect(pending.next, 303);
  const audience = c.env.APPLE_SERVICES_ID;
  const apple =
    audience && typeof form.id_token === "string"
      ? await verifyAppleIdentityToken(form.id_token, pending.nonce, [audience])
      : null;
  if (!apple) return c.redirect("/login?apple=failed", 303);
  // `user` arrives only on the first login with this app: {"name":{"firstName","lastName"},"email"}.
  let name: string | null = null;
  try {
    const user =
      typeof form.user === "string"
        ? (JSON.parse(form.user) as { name?: { firstName?: string; lastName?: string } })
        : null;
    name = [user?.name?.firstName, user?.name?.lastName].filter(Boolean).join(" ").trim().slice(0, 80) || null;
  } catch {
    /* no name */
  }
  const code = typeof form.code === "string" ? form.code : undefined;
  const result = await signInExternal(
    c.env,
    { provider: "apple", sub: apple.sub, email: apple.email, name },
    { locale: pending.locale, region: pending.region ?? null, time_zone: pending.tz ?? null },
  );
  if ("error" in result) {
    if (result.error === "apple_link_password_required" && c.env.GOOGLE_TOKEN_KEK) {
      const link = {
        sub: apple.sub,
        email: apple.email,
        name,
        audience: apple.audience,
        code,
        exp: Date.now() + 600_000,
      };
      setCookie(c, APPLE_LINK, await sealSecret(JSON.stringify(link), c.env.GOOGLE_TOKEN_KEK), {
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
        path: APPLE_COOKIE_PATH,
        maxAge: 600,
      });
      return c.redirect(`/login?apple=link&next=${encodeURIComponent(pending.next)}`, 303);
    }
    return c.redirect(`/login?apple=${result.error === "apple_account_conflict" ? "conflict" : "failed"}`, 303);
  }
  if (code) await keepAppleToken(c.env, result.userId, apple, code, appleRedirectUri(c.env));
  await startSession(c, result.userId);
  return c.redirect(pending.next, 303);
});

// The account already exists with a password: the person confirms the password on the login screen and Apple gets
// linked.
authRoutes.post("/apple/link", zValidator("json", appleLinkSchema), async (c) => {
  const raw = getCookie(c, APPLE_LINK);
  if (!raw || !c.env.GOOGLE_TOKEN_KEK) return c.json({ error: "apple_link_expired" }, 410);
  let link: { sub: string; email: string | null; name: string | null; audience: string; code?: string; exp: number };
  try {
    link = JSON.parse(await openSecret(raw, c.env.GOOGLE_TOKEN_KEK));
  } catch {
    return c.json({ error: "apple_link_expired" }, 410);
  }
  if (link.exp < Date.now()) return c.json({ error: "apple_link_expired" }, 410);
  const result = await signInExternal(
    c.env,
    { provider: "apple", sub: link.sub, email: link.email, name: link.name },
    { password: c.req.valid("json").password },
  );
  if ("error" in result) return c.json({ error: result.error }, result.status);
  deleteCookie(c, APPLE_LINK, { path: APPLE_COOKIE_PATH, secure: true, sameSite: "Lax" });
  if (link.code)
    await keepAppleToken(
      c.env,
      result.userId,
      { sub: link.sub, email: link.email, audience: link.audience },
      link.code,
      appleRedirectUri(c.env),
    );
  return finishExternal(c, result.userId, "invalid_apple_credential");
});

// Who am I: hydrates the client on boot. 401 if there is no valid session.
authRoutes.get("/me", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  // Retroactive (N23) in the same batch: the claim of the current free theme comes from users itself, so boot pays
  // one D1 round trip after the session, not three. The day's open goes in the same batch: before, it depended on
  // PATCH /device-context, which the client only sends when region or time zone is missing, and almost no open was
  // counted.
  const [user, , claims, opened] = await c.env.DB.batch<UserRow | { theme: string }>([
    c.env.DB.prepare(USER_SELECT).bind(userId),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO theme_claims (id, user_id, theme)
       SELECT ?2, id, theme FROM users WHERE id = ?1 AND theme NOT IN (SELECT value FROM json_each(?3))`,
    ).bind(userId, crypto.randomUUID(), JSON.stringify(PREMIUM_THEMES)),
    c.env.DB.prepare("SELECT theme FROM theme_claims WHERE user_id = ?1 ORDER BY claimed_at, theme").bind(userId),
    dailyOpenStatement(c.env.DB, userId),
  ]);
  const row = user.results[0] as UserRow | undefined;
  if (!row) return c.json({ error: "unauthorized" }, 401);
  if (opened?.meta.changes === 1) await recordFirstOpenOfDay(c.env, userId);
  // New account (or older than #67): the first /me sets the pricing country from IP, time zone and language.
  if (!row.price_country)
    row.price_country =
      (
        await ensurePriceCountry(
          c.env,
          userId,
          ipCountry((n) => c.req.header(n)),
        )
      ).country || null;
  return c.json({
    user: publicUser(
      row,
      (claims.results as { theme: string }[]).map((r) => r.theme),
    ),
  });
});

// PATCH /me: updates personal profile choices (theme, mode, language, name and currency). /auth/* is mounted
// WITHOUT requireAuth (register/login must be public), so the session is resolved manually here: same logic as GET
// /me above.
authRoutes.patch("/me", zValidator("json", updateMeSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const result = await updateAccountPreferences(c.env, userId, c.req.valid("json"));
  if (!result.ok)
    return c.json(
      {
        error: result.error,
        ...(result.error === "premium_required" ? { feature: "themes", theme: result.theme } : {}),
      },
      result.status,
    );

  const user = await fetchUser(c.env.DB, userId);
  // N23: when the theme changes, the new one becomes a claim (INSERT OR IGNORE = idempotent); on a change that does
  // not touch the theme, reseeding the current one is a no-op. This is where "adopted the theme → keeps it"
  // happens.
  const claims = await claimAndListThemes(c.env.DB, userId, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

// POST /progress: first-use milestones stored on the ACCOUNT: end of onboarding and dismissed first-visit tips.
// Idempotent and additive only (COALESCE keeps the first date).
authRoutes.post("/progress", zValidator("json", accountProgressSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const body = c.req.valid("json");
  if (body.onboarded) {
    await c.env.DB.prepare("UPDATE users SET onboarded_at = COALESCE(onboarded_at, datetime('now')) WHERE id = ?1")
      .bind(userId)
      .run();
  }
  if (body.hint_seen) {
    const row = await c.env.DB.prepare("SELECT hints_seen FROM users WHERE id = ?1")
      .bind(userId)
      .first<{ hints_seen: string | null }>();
    const seen = parseHintsSeen(row?.hints_seen ?? null);
    if (!seen.includes(body.hint_seen)) {
      await c.env.DB.prepare("UPDATE users SET hints_seen = ?1 WHERE id = ?2")
        .bind(JSON.stringify([...seen, body.hint_seen].slice(-50)), userId)
        .run();
    }
  }
  const user = await fetchUser(c.env.DB, userId);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const claims = await claimAndListThemes(c.env.DB, userId, user.theme);
  return c.json({ user: publicUser(user, claims) });
});

// PATCH /device-context: the device silently updates its technical context. The account time zone is the single
// source (events, Today, Rhythm, Statistics, quotas) and only changes in Settings (PATCH /me): here the device only
// fills in an account that has no time zone yet. Old apps keep sending the zone on every open; COALESCE makes them
// ineffective.
authRoutes.patch("/device-context", zValidator("json", deviceContextSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const body = c.req.valid("json");
  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;
  if (body.region !== undefined) {
    sets.push(`region = ?${n}`);
    vals.push(body.region);
    n++;
  }
  if (body.time_zone !== undefined) {
    sets.push(`time_zone = COALESCE(time_zone, ?${n})`);
    vals.push(body.time_zone);
    n++;
  }
  if (sets.length === 1) return c.json({ error: "nothing_to_update" }, 400);

  await c.env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?${n}`)
    .bind(...vals, userId)
    .run();
  await recordDailyOpen(c.env, userId);
  const user = await fetchUser(c.env.DB, userId);
  const claims = await claimAndListThemes(c.env.DB, userId, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

authRoutes.post("/logout", async (c) => {
  const expected = c.req.header("X-Eutimea-Account");
  if (expected !== undefined) {
    const userId = await resolveUserId(c);
    // The check never authorizes. An already expired session can still log out.
    if (userId && expected !== userId) return c.json({ error: "account_mismatch" }, 409);
  }
  await endSession(c, { clearCookie: expected === undefined });
  return c.json({ ok: true });
});

// Ends the account's other sessions (lost device, borrowed computer); this one continues.
authRoutes.post("/logout-others", async (c) => {
  const userId = await resolveUserId(c);
  const keep = await currentSessionId(c);
  if (!userId || !keep) return c.json({ error: "unauthorized" }, 401);
  const result = await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND id != ?2")
    .bind(userId, keep)
    .run();
  return c.json({ ok: true, ended: result.meta.changes ?? 0 });
});

// --- ACCOUNT MANAGEMENT (logged in) ---
// /auth/* is public (no requireAuth), so each route from here on resolves the session by hand, like /me.

// POST /password: changes the password while logged in: checks the current one, writes the new one, kills the OTHER
// sessions (hygiene) keeping this device's alive. PBKDF2 at 100k (do NOT raise: it hangs workerd; see
// worker/auth/password.ts).
//
// Encryption at rest (catastrophic failure #1): the user's MK is wrapped with the password (KEK derived from it).
// If the password changes and the envelope is NOT re-wrapped in the same request, the old envelope is orphaned
// (only the OLD password opens the MK) and all encrypted content becomes unreadable forever (it is zero-knowledge;
// the worker has no way to recover anything). The guard below refuses the change for anyone who HAS a key
// (`user_keys`) and did not bring a new `mk_wrapped_pw`; whoever never enabled encryption (the vast majority today)
// passes straight through, with no change in behavior.
authRoutes.post("/password", zValidator("json", changePasswordSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const { current_password, new_password, mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");

  const ident = await c.env.DB.prepare(
    "SELECT secret FROM auth_identities WHERE user_id = ?1 AND provider = 'password'",
  )
    .bind(userId)
    .first<{ secret: string | null }>();
  if (!ident?.secret || !(await verifyPassword(current_password, ident.secret))) {
    return c.json({ error: "wrong_password" }, 401);
  }

  const hasKeys = await c.env.DB.prepare("SELECT 1 FROM user_keys WHERE user_id = ?1").bind(userId).first();
  if (hasKeys && !mk_wrapped_pw) {
    return c.json({ error: "keys_rewrap_required" }, 422);
  }

  const secret = await hashPassword(new_password);
  const keep = await currentSessionId(c); // hash of the current session: survives the change
  const batch = [
    c.env.DB.prepare("UPDATE auth_identities SET secret = ?1 WHERE user_id = ?2 AND provider = 'password'").bind(
      secret,
      userId,
    ),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND id != ?2").bind(userId, keep ?? ""),
  ];
  // Atomicity (same batch): new password and new envelope go up together or neither does. mk_wrapped_rc is OPTIONAL
  // here on purpose: changing the password does not change the recovery code KEK (it derives from the code, not
  // from the password), so the client normally sends only mk_wrapped_pw.
  if (mk_wrapped_pw) {
    if (mk_wrapped_rc) {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, mk_wrapped_rc = ?2, updated_at = datetime('now') WHERE user_id = ?3",
        ).bind(mk_wrapped_pw, mk_wrapped_rc, userId),
      );
    } else {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, updated_at = datetime('now') WHERE user_id = ?2",
        ).bind(mk_wrapped_pw, userId),
      );
    }
  }
  await c.env.DB.batch(batch);
  return c.json({ ok: true });
});

// DELETE /me: deletes the account (LGPD). CASCADE deletion scoped by user_id in EVERY user table (CONTRACTS §9: no
// query without user_id, deleting included). Atomic batch; then ends the session. Authorship of items in OTHER
// owners' sources becomes NULL (does not remove their item).
authRoutes.delete("/me", zValidator("json", deleteAccountSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const expected = c.req.header("X-Eutimea-Account");
  // Checks the account shown in the client before reauthenticating or deleting any data.
  if (expected !== undefined && expected !== userId) return c.json({ error: "account_mismatch" }, 409);
  // re-auth: deleting is IRREVERSIBLE → requires the current password when the account has one (same standard as
  // password change; a stolen or replayed cookie is not enough to destroy everything).
  const { current_password } = c.req.valid("json");
  const pwIdent = await c.env.DB.prepare(
    "SELECT secret FROM auth_identities WHERE user_id = ?1 AND provider = 'password'",
  )
    .bind(userId)
    .first<{ secret: string | null }>();
  if (pwIdent?.secret && !(current_password && (await verifyPassword(current_password, pwIdent.secret)))) {
    return c.json({ error: "wrong_password" }, 401);
  }
  const db = c.env.DB;

  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireBillingLock(db, userId);
    await closeBillingAccount(c.env, userId);
  } catch {
    await release?.();
    return c.json({ error: "billing_cancellation_failed" }, 503);
  }
  try {
    await removeAssistantFiles(c.env, userId);
    await revokeAppleTokens(c.env, userId);
    await db.batch([
      // Sign in with Apple: the encrypted refresh token, already revoked above.
      db.prepare("DELETE FROM apple_tokens WHERE user_id = ?1").bind(userId),
      // Google connection: removes states, links and the encrypted refresh token. Deletes nothing in Google.
      db.prepare("DELETE FROM google_calendar_event_links WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM google_calendar_native_receipts WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM google_calendar_oauth_states WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM google_calendar_connections WHERE user_id = ?1").bind(userId),
      // 1) mirror / completions / flags
      db.prepare("DELETE FROM completion_log WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM item_flags WHERE user_id = ?1").bind(userId),
      // 2) agenda
      db.prepare("DELETE FROM agenda_exceptions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM agenda_events WHERE user_id = ?1").bind(userId),
      // 2b) SHARED notebook: members/invitations of MY notes (before deleting them, otherwise the subquery does not
      // find them) + my memberships/invitations in OTHERS' notes. Does not trust the D1 cascade (same N23 pattern
      // as theme_claims), otherwise the deleted user's id survives in others' notes.
      db
        .prepare("DELETE FROM note_page_members WHERE note_page_id IN (SELECT id FROM note_pages WHERE user_id = ?1)")
        .bind(userId),
      db
        .prepare("DELETE FROM note_invites WHERE note_page_id IN (SELECT id FROM note_pages WHERE user_id = ?1)")
        .bind(userId),
      db.prepare("DELETE FROM note_page_members WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM note_invites WHERE created_by = ?1").bind(userId),
      // 3) notebook / misc scoped by user_id
      db
        .prepare("DELETE FROM note_image_chunks WHERE image_id IN (SELECT id FROM note_images WHERE user_id = ?1)")
        .bind(userId),
      db.prepare("DELETE FROM note_images WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM note_pages WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM suggestions WHERE user_id = ?1").bind(userId),
      db
        .prepare(
          "DELETE FROM support_ticket_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?1)",
        )
        .bind(userId),
      db.prepare("UPDATE support_ticket_messages SET author_user_id = NULL WHERE author_user_id = ?1").bind(userId),
      db.prepare("DELETE FROM support_tickets WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM assistant_messages WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM assistant_conversations WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM rhythm_milestones WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM rhythm_day_recognitions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM rhythm_progress_state WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM streak_marks WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM account_streak_state WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM streak_freezes WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM daily_missions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM weekly_cards WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM duo_weeks WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM writing_days WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM account_milestones WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM today_priorities WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM finance_book_budgets WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM friendships WHERE user_a = ?1 OR user_b = ?1").bind(userId),
      db.prepare("DELETE FROM friend_invites WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM friend_nudges WHERE from_user = ?1 OR to_user = ?1").bind(userId),
      db.prepare("DELETE FROM premium_rewards WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM theme_claims WHERE user_id = ?1").bind(userId), // N23 (the house does not trust D1's cascade)
      db.prepare("DELETE FROM entitlements WHERE user_id = ?1").bind(userId),
      // Finance: child before parent, because the house does not trust D1's cascade (N23 pattern).
      db.prepare("DELETE FROM finance_transactions WHERE user_id = ?1").bind(userId), // 0051
      db.prepare("DELETE FROM finance_accounts WHERE user_id = ?1").bind(userId), // 0051
      db.prepare("DELETE FROM finance_subscriptions WHERE user_id = ?1").bind(userId), // 0050
      db.prepare("DELETE FROM finance_books WHERE user_id = ?1").bind(userId), // 0051
      db.prepare("DELETE FROM sync_meta WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM product_metric_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM onboarding_metric_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM onboarding_action_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM onboarding_journey_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM auth_tokens WHERE user_id = ?1").bind(userId),
      // 3b) encryption at rest (0019): without the envelopes the ciphertext returns to nobody, but the house does
      // not trust D1's cascade (same N23 pattern), so delete by hand.
      db.prepare("DELETE FROM content_keys WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM user_keys WHERE user_id = ?1").bind(userId),
      // 4) sharing: invitations I created and my memberships; and whatever hangs on MY sources
      db
        .prepare(
          `DELETE FROM copy_invite_acceptances
       WHERE accepted_by = ?1 OR token IN (
         SELECT token FROM copy_invites
         WHERE created_by = ?1 OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)
       )`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM copy_invites
       WHERE created_by = ?1 OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM source_ownership_history
       WHERE from_user_id = ?1 OR to_user_id = ?1
          OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM source_transfer_requests
       WHERE from_user_id = ?1 OR to_user_id = ?1
          OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)`,
        )
        .bind(userId),
      db.prepare("DELETE FROM share_invites WHERE created_by = ?1").bind(userId),
      db.prepare("DELETE FROM share_requests WHERE from_user = ?1 OR to_user = ?1").bind(userId),
      db.prepare("DELETE FROM source_item_assignees WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM agenda_event_assignees WHERE user_id = ?1 OR assigned_by = ?1").bind(userId),
      db.prepare("DELETE FROM source_members WHERE user_id = ?1").bind(userId),
      db
        .prepare("DELETE FROM source_members WHERE source_id IN (SELECT id FROM sources WHERE user_id = ?1)")
        .bind(userId),
      db
        .prepare("DELETE FROM source_categories WHERE source_id IN (SELECT id FROM sources WHERE user_id = ?1)")
        .bind(userId),
      // authorship in OTHER owners' sources: releases the reference without deleting someone else's item
      db.prepare("UPDATE source_items SET created_by = NULL WHERE created_by = ?1").bind(userId),
      // 5) own structure
      db.prepare("DELETE FROM source_items WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM sources WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM categories WHERE user_id = ?1").bind(userId),
      // 0081: the triggers above may record tombstones during deletion. Cleaning up after the sources avoids
      // retaining any account identifier.
      db.prepare("DELETE FROM statistics_completion_state WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_rhythm_item_names WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_rhythm_item_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_rhythm_source_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_coverage WHERE user_id = ?1").bind(userId),
      // Founder Batch (0127): Pix orders by the account and by its emails, sends and unsubscribes. Before
      // auth_identities, otherwise the email subquery finds nothing.
      db
        .prepare(
          `DELETE FROM founder_pix_requests WHERE user_id = ?1 OR account_email IN (
         SELECT lower(email) FROM auth_identities WHERE user_id = ?1 AND email IS NOT NULL
         UNION SELECT lower(provider_uid) FROM auth_identities WHERE user_id = ?1 AND provider = 'password')`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM marketing_opt_outs WHERE email IN (
         SELECT lower(email) FROM auth_identities WHERE user_id = ?1 AND email IS NOT NULL
         UNION SELECT lower(provider_uid) FROM auth_identities WHERE user_id = ?1 AND provider = 'password')`,
        )
        .bind(userId),
      db.prepare("DELETE FROM founder_email_sends WHERE user_id = ?1").bind(userId),
      // 6) identity / sessions / the account
      db.prepare("DELETE FROM auth_identities WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM users WHERE id = ?1").bind(userId),
      // The cascade of a member account removes its tracks only here and fires tombstones after deleting its own
      // source. Cleaning last prevents any retention of the identifier.
      db.prepare("DELETE FROM reading_track_sync_versions WHERE owner_id = ?1").bind(userId),
      db.prepare("DELETE FROM reading_sync_receipts WHERE user_id = ?1").bind(userId),
      // Each tool's version log stores owner_id without an FK to users, and the triggers above have just written
      // the tombstones of the deleted sources. Whoever was still a member of a source discards the replica through
      // the accessible source list, without needing those tombstones.
      ...SYNC_VERSION_TABLES.map((table) => db.prepare(`DELETE FROM ${table} WHERE owner_id = ?1`).bind(userId)),
      // The Assistant budget identifies the account inside the resource name, without an FK.
      db.prepare("DELETE FROM assistant_budget_reservations WHERE resource = ?1").bind(`user_neurons:${userId}`),
      db.prepare("DELETE FROM assistant_budget WHERE resource = ?1").bind(`user_neurons:${userId}`),
    ]);

    await endSession(c, { clearCookie: expected === undefined }); // The batch already revoked all account sessions.
    return c.json(expected === undefined ? { ok: true } : { ok: true, deleted_user_id: userId });
  } finally {
    await release();
  }
});

// GET /export: downloads EVERYTHING that belongs to the user (LGPD), reusing the user_id queries (§9).
/**
 * GET /retired-data: does the account have anything stored in the tools that left the interface in the 2026-11
 * redesign? Only a yes or no, for the one-time notice in Today (ReformNotice). Does not return content.
 */
authRoutes.get("/retired-data", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const row = await c.env.DB.prepare(
    `SELECT EXISTS(SELECT 1 FROM note_pages WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM finance_transactions WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM finance_subscriptions WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM reading_books WHERE user_id = ?1 AND deleted = 0)
         OR EXISTS(SELECT 1 FROM assistant_conversations WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM sources WHERE user_id = ?1 AND type IN (SELECT value FROM json_each(?2))) AS has`,
  )
    .bind(userId, JSON.stringify([...RETIRED_SOURCE_TYPES]))
    .first<{ has: number }>();
  return c.json({ has: row?.has === 1 });
});

authRoutes.get("/export", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const q = (sql: string) => db.prepare(sql).bind(userId).all();

  const user = await fetchUser(db, userId);
  const themeClaims = await listThemeClaims(db, userId); // pure read in the export (no seeding)
  const [
    categories,
    sources,
    items,
    notesRaw,
    eventsRaw,
    exceptionsRaw,
    completions,
    flags,
    suggestions,
    scenariosRaw,
    financeRaw,
    booksRaw,
    accountsRaw,
    txRaw,
    productMetrics,
    onboardingMetrics,
    assistantConversationsRaw,
    assistantMessagesRaw,
    rhythmDays,
    rhythmMilestones,
    rhythmState,
    readingTracks,
    readingDailyEntries,
  ] = await Promise.all([
    q("SELECT * FROM categories WHERE user_id = ?1"),
    q("SELECT * FROM sources WHERE user_id = ?1"),
    q("SELECT * FROM source_items WHERE user_id = ?1"),
    q("SELECT * FROM note_pages WHERE user_id = ?1"),
    q("SELECT * FROM agenda_events WHERE user_id = ?1"),
    q("SELECT * FROM agenda_exceptions WHERE user_id = ?1"),
    q("SELECT * FROM completion_log WHERE user_id = ?1"),
    q("SELECT * FROM item_flags WHERE user_id = ?1"),
    q("SELECT * FROM suggestions WHERE user_id = ?1"),
    q("SELECT * FROM scenarios WHERE user_id = ?1"),
    // The button left Settings on 2026-09-03; the ROUTE stayed, and with it the contract that the export brings
    // everything that belongs to the person. A new table left out does not vanish from the export: it vanishes from
    // the person's right to take their own data away.
    q("SELECT * FROM finance_subscriptions WHERE user_id = ?1"),
    // 0051: the books, accounts/cards and transactions. For the same reason as above: a new table left out of the
    // export does not vanish from the export, it vanishes from the person's right to take their own data away.
    q("SELECT * FROM finance_books WHERE user_id = ?1"),
    q("SELECT * FROM finance_accounts WHERE user_id = ?1"),
    q("SELECT * FROM finance_transactions WHERE user_id = ?1"),
    q(
      "SELECT event, dedupe_hash, occurred_on, created_at FROM product_metric_events WHERE user_id = ?1 ORDER BY occurred_on, event",
    ),
    q("SELECT event, created_at FROM onboarding_metric_events WHERE user_id = ?1 ORDER BY created_at,event"),
    q("SELECT * FROM assistant_conversations WHERE user_id = ?1 ORDER BY updated_at,id"),
    q("SELECT * FROM assistant_messages WHERE user_id = ?1 ORDER BY conversation_id,position"),
    q("SELECT * FROM rhythm_day_recognitions WHERE user_id = ?1 ORDER BY source_id,local_date"),
    q("SELECT * FROM rhythm_milestones WHERE user_id = ?1 ORDER BY source_id,days"),
    q("SELECT * FROM rhythm_progress_state WHERE user_id = ?1 ORDER BY source_id"),
    q("SELECT * FROM reading_tracks WHERE user_id = ?1 ORDER BY created_at,id"),
    q("SELECT * FROM reading_daily_entries WHERE user_id = ?1 ORDER BY track_id,local_date"),
  ]);

  // Class C (docs/ENCRYPTION.md): decrypts title/body BEFORE the JSON leaves the database. Without this, the
  // promise "your data comes out as readable JSON" (landing + /privacy) would silently break the moment encryption
  // turned on (CONTENT_KEK). worker/lib/exportCrypto.ts is the only place that knows which tables/columns are Class
  // C; covering a new table in the next slices is an entry there, not more if/else here.
  const notes = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "note_pages",
    notesRaw.results as Record<string, unknown>[],
  );
  const events = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "agenda_events",
    eventsRaw.results as Record<string, unknown>[],
  );
  const exceptions = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "agenda_exceptions",
    exceptionsRaw.results as Record<string, unknown>[],
  );
  // 0023: sources.title, source_items (title+payload) and categories.name entered Class C in this slice. Without
  // this the export would leak raw ciphertext (title="" + title_enc="eutc1...") the day encryption turned on,
  // silently breaking the same promise notes/events already keep.
  const decCategories = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "categories",
    categories.results as Record<string, unknown>[],
  );
  const decSourcesRaw = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "sources",
    sources.results as Record<string, unknown>[],
  );
  const decItems = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "source_items",
    items.results as Record<string, unknown>[],
  );
  const decScenarios = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "scenarios",
    scenariosRaw.results as Record<string, unknown>[],
  );
  const decFinance = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_subscriptions",
    financeRaw.results as Record<string, unknown>[],
  );
  const decBooks = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_books",
    booksRaw.results as Record<string, unknown>[],
  );
  const decAccounts = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_accounts",
    accountsRaw.results as Record<string, unknown>[],
  );
  const decTx = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_transactions",
    txRaw.results as Record<string, unknown>[],
  );

  // 0025 (migrations/0025_tasks_section_id.sql): Tasks sections[] replaced NAME with ID: the label (Class C) goes
  // to `sections_label_enc`, outside `config_json`. decryptRowsForExport (above) only knows how to decrypt
  // plaintext-column/encrypted-column pairs and payload_json blobs, not this format (id→label map decorating an
  // array inside config_json). Without this step the export would show only the opaque id in
  // `config_json.sections`, breaking the SAME "readable data" promise title/name keep. They decorate the same way
  // as the API (GET /sources: decorateSectionsForClient). NO type filter, on purpose. The `tasks`/`planner` list
  // forgot `timetable` and the grid inside `cycle` (both have `planner_conv = 1`, sources.ts, the same condition
  // that decides to write the sidecar), and the export came out with the grid WITHOUT `label`/`detail` and with raw
  // `planner_text_enc` in the column, because decryptRowsForExport only knows plaintext-column/encrypted-column
  // pairs. In an LGPD export, unreadable data is data not delivered. Both decorators already return early when the
  // row has not been converted (`sections_conv !== 1`, `planner_conv !== 1`), so running them on every source costs
  // no query at all, and it is literally what GET /sources does. A new type with a sidecar works on its own; a list
  // depends on someone remembering, and it already forgot once.
  const decSources = await Promise.all(
    decSourcesRaw.map(async (row) => {
      let config: Record<string, unknown>;
      try {
        config = JSON.parse(row.config_json as string) as Record<string, unknown>;
      } catch {
        return row;
      }
      const decorated = await decorateSourceConfigForClient(
        db,
        c.env,
        "sources",
        row as unknown as SectionLabelsRow & PlannerTextRow,
        config,
      );
      // Same pact as decryptRowsForExport (`copy[f.enc] = null`): once the text is rebuilt into the config, the
      // encrypted column is zeroed. The rule is written in tests/exportCrypto.test.ts ("the Worker drops title_enc;
      // the person sees no trace of encryption"), and both sidecars escaped it, traveling as opaque base64 next to
      // the data they had already become.
      return {
        ...row,
        config_json: JSON.stringify(decorated),
        planner_text_enc: null,
        sections_label_enc: null,
      };
    }),
  );

  return c.json(
    {
      exported_at: new Date().toISOString(),
      user: user ? publicUser(user, themeClaims) : null,
      categories: decCategories,
      sources: decSources,
      items: decItems,
      notes,
      events,
      exceptions,
      completions: completions.results,
      flags: flags.results,
      suggestions: suggestions.results,
      scenarios: decScenarios,
      finance_subscriptions: decFinance,
      finance_books: decBooks,
      finance_accounts: decAccounts,
      finance_transactions: decTx,
      product_metrics: productMetrics.results,
      onboarding_metrics: onboardingMetrics.results,
      onboarding_actions: (
        await q(
          "SELECT event,occurred_on,created_at FROM onboarding_action_events WHERE user_id=?1 ORDER BY created_at,event",
        )
      ).results,
      onboarding_journey: (
        await q(
          "SELECT event,action_kind,created_at FROM onboarding_journey_events WHERE user_id=?1 ORDER BY created_at,event,action_kind",
        )
      ).results,
      assistant_conversations: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "assistant_conversations",
        assistantConversationsRaw.results,
      ),
      assistant_messages: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "assistant_messages",
        assistantMessagesRaw.results,
      ),
      ...(await exportAssistant(c.env, userId)),
      rhythm_day_recognitions: rhythmDays.results,
      rhythm_milestones: rhythmMilestones.results,
      rhythm_progress_state: rhythmState.results,
      streak_marks: (await q("SELECT * FROM streak_marks WHERE user_id=?1 ORDER BY local_date,source_key")).results,
      account_streak_state: (await q("SELECT * FROM account_streak_state WHERE user_id=?1")).results,
      streak_freezes: (await q("SELECT * FROM streak_freezes WHERE user_id=?1 ORDER BY local_date")).results,
      daily_missions: (await q("SELECT * FROM daily_missions WHERE user_id=?1 ORDER BY local_date,slot")).results,
      weekly_cards: (await q("SELECT * FROM weekly_cards WHERE user_id=?1 ORDER BY week_start")).results,
      duo_weeks: (await q("SELECT * FROM duo_weeks WHERE user_id=?1 ORDER BY week_start")).results,
      writing_days: (await q("SELECT * FROM writing_days WHERE user_id=?1 ORDER BY local_date")).results,
      account_milestones: (await q("SELECT * FROM account_milestones WHERE user_id=?1 ORDER BY days")).results,
      today_priorities: (await q("SELECT * FROM today_priorities WHERE user_id=?1 ORDER BY local_date")).results,
      finance_book_budgets: (
        await q("SELECT book_id,budgets_json,updated_at FROM finance_book_budgets WHERE user_id=?1")
      ).results,
      // Notebook images: metadata and download address (the same route as the page, with the session); the bytes do
      // not go into the JSON so the export does not blow the Worker's memory.
      note_images: (
        (await q("SELECT id,page_id,mime,bytes,created_at FROM note_images WHERE user_id=?1 ORDER BY created_at"))
          .results as { id: string }[]
      ).map((row) => ({ ...row, download: `/api/writing/images/${row.id}` })),
      // Friendships: only the id and date; the other side belongs to another account and does not go into the
      // export.
      premium_rewards: (await q("SELECT * FROM premium_rewards WHERE user_id=?1 ORDER BY granted_on")).results,
      share_requests: (
        await q(
          "SELECT id, source_id, created_at, expires_at FROM share_requests WHERE from_user=?1 ORDER BY created_at",
        )
      ).results,
      friendships: (await q("SELECT id, created_at FROM friendships WHERE user_a=?1 OR user_b=?1 ORDER BY created_at"))
        .results,
      statistics_coverage: (await q("SELECT * FROM statistics_coverage WHERE user_id=?1")).results,
      statistics_rhythm_item_names: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "statistics_rhythm_item_names",
        (await q("SELECT * FROM statistics_rhythm_item_names WHERE user_id=?1 ORDER BY recorded_at,id")).results,
      ),
      statistics_rhythm_item_events: (
        await q("SELECT * FROM statistics_rhythm_item_events WHERE user_id=?1 ORDER BY recorded_at,id")
      ).results,
      statistics_rhythm_source_events: (
        await q("SELECT * FROM statistics_rhythm_source_events WHERE user_id=?1 ORDER BY recorded_at,id")
      ).results,
      statistics_completion_state: (
        await q("SELECT * FROM statistics_completion_state WHERE user_id=?1 ORDER BY completed_at,source_key")
      ).results,
      reading_tracks: readingTracks.results,
      reading_daily_entries: readingDailyEntries.results,
      reading_books: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "reading_books",
        (await q("SELECT * FROM reading_books WHERE user_id=?1 AND deleted=0")).results,
      ),
      reading_shelves: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "reading_shelves",
        (await q("SELECT * FROM reading_shelves WHERE user_id=?1 AND deleted=0 AND internal=0")).results,
      ),
      reading_shelf_books: (
        await q(
          "SELECT r.* FROM reading_shelf_books r JOIN reading_shelves s ON s.id=r.shelf_id WHERE s.user_id=?1 AND s.deleted=0",
        )
      ).results,
      reading_shelf_areas: (
        await q(
          "SELECT r.* FROM reading_shelf_areas r JOIN reading_shelves s ON s.id=r.shelf_id WHERE s.user_id=?1 AND s.deleted=0",
        )
      ).results,
      reading_sessions: (await q("SELECT * FROM reading_sessions WHERE user_id=?1")).results,
      reading_days: (await q("SELECT * FROM reading_days WHERE user_id=?1")).results,
      reading_queue: (await q("SELECT * FROM reading_queue WHERE user_id=?1")).results,
    },
    200,
    { "Content-Disposition": 'attachment; filename="eutimea-export.json"' },
  );
});

// --- EMAIL CONFIRMATION ---

// POST /verify/request: logged in: (re)sends the confirmation link. Without the EMAIL binding, logs to the console.
authRoutes.post("/verify/request", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const user = await fetchUser(c.env.DB, userId);
  if (!user?.email) return c.json({ error: "no_email" }, 422);
  if (user.email_verified_at != null) return c.json({ ok: true, already: true });
  await issueVerifyToken(c.env, userId, user.email, user.locale);
  return c.json({ ok: true });
});

// POST /verify/confirm {token}: public (the email link may be opened logged out). Marks the email as confirmed.
// Atomic token consumption (anti-TOCTOU), as in reset.
authRoutes.post("/verify/confirm", zValidator("json", verifyConfirmSchema), async (c) => {
  const { token } = c.req.valid("json");
  const row = await c.env.DB.prepare(
    "SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ?1 AND purpose = 'verify'",
  )
    .bind(await hashToken(token))
    .first<{ id: string; user_id: string; expires_at: number; used_at: number | null }>();
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    return c.json({ error: "invalid_token" }, 422);
  }
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_token" }, 422);

  await c.env.DB.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?1").bind(row.user_id).run();
  return c.json({ ok: true });
});

// The code is born at password sign-up. The link confirmation route stays above so old emails are not invalidated,
// but the two formats are not mixed, to keep the contracts clear.
authRoutes.post("/verify/signup/confirm", zValidator("json", signupVerifyConfirmSchema), async (c) => {
  const { email, code } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();
  // Per email, not per IP: switching IPs does not reopen the guesses. The attempt is counted BEFORE comparing the
  // code, so parallel guesses do not all pass the check. Once exhausted, the pending code is invalidated and the
  // person requests another (resending requires the password).
  const codeRiskKey = await hashToken(`signup-code\n${normEmail}`);
  const attempt = await recordLoginFailure(c.env.DB, codeRiskKey, now);
  const ident = await c.env.DB.prepare(
    "SELECT user_id FROM auth_identities WHERE provider = 'password' AND provider_uid = ?1",
  )
    .bind(normEmail)
    .first<{ user_id: string }>();
  const burnCode = async () => {
    if (ident)
      await c.env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify_signup'")
        .bind(ident.user_id)
        .run();
  };
  if (attempt > SIGNUP_CODE_RISK_THRESHOLD) {
    await burnCode();
    return c.json({ error: "rate_limited" }, 429);
  }
  const row =
    ident &&
    (await c.env.DB.prepare(
      "SELECT id, expires_at, used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify_signup' AND token_hash = ?2",
    )
      .bind(ident.user_id, await hashAuthCode("verify_signup", ident.user_id, code))
      .first<{ id: string; expires_at: number; used_at: number | null }>());
  if (!ident || !row || row.used_at !== null || row.expires_at <= now) {
    if (attempt >= SIGNUP_CODE_RISK_THRESHOLD) await burnCode();
    return c.json({ error: "invalid_code" }, 422);
  }
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_code" }, 422);
  await c.env.DB.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?1")
    .bind(ident.user_id)
    .run();
  await c.env.DB.prepare("DELETE FROM auth_login_risk WHERE risk_key = ?1").bind(codeRiskKey).run();
  await startSession(c, ident.user_id);
  const user = await fetchUser(c.env.DB, ident.user_id);
  const claims = await claimAndListThemes(c.env.DB, ident.user_id, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

// --- UNLOCK BY CODE ---
// After ACCOUNT_LOCK_THRESHOLD wrong passwords, password sign-in pauses and the account email receives a code. It
// frees the account and opens a session: whoever has the code has proven ownership of the address, the same
// guarantee as password reset.

// POST /unlock/resend {email}: always 200. Only sends if the account exists and is paused.
authRoutes.post("/unlock/resend", zValidator("json", unlockRequestSchema), async (c) => {
  const normEmail = c.req.valid("json").email.trim().toLowerCase();
  const ident = await c.env.DB.prepare(
    `SELECT ai.user_id, u.locale
     FROM auth_identities ai JOIN users u ON u.id = ai.user_id
     WHERE ai.provider = 'password' AND ai.provider_uid = ?1`,
  )
    .bind(normEmail)
    .first<{ user_id: string; locale: string | null }>();
  if (ident && (await accountLocked(c.env.DB, await accountLockKey(normEmail), Date.now()))) {
    afterResponse(c, issueUnlockCode(c.env, ident.user_id, normEmail, ident.locale));
  }
  return c.json({ ok: true });
});

// POST /unlock/confirm {email, code}: same guess counter as /verify/signup/confirm.
authRoutes.post("/unlock/confirm", zValidator("json", signupVerifyConfirmSchema), async (c) => {
  const { email, code } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();
  const codeRiskKey = await unlockCodeRiskKey(normEmail);
  const attempt = await recordLoginFailure(c.env.DB, codeRiskKey, now);
  const ident = await c.env.DB.prepare(
    "SELECT user_id FROM auth_identities WHERE provider = 'password' AND provider_uid = ?1",
  )
    .bind(normEmail)
    .first<{ user_id: string }>();
  const burnCode = async () => {
    if (ident)
      await c.env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'login_unlock'")
        .bind(ident.user_id)
        .run();
  };
  if (attempt > SIGNUP_CODE_RISK_THRESHOLD) {
    await burnCode();
    return c.json({ error: "rate_limited" }, 429);
  }
  const row =
    ident &&
    (await c.env.DB.prepare(
      "SELECT id, expires_at, used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'login_unlock' AND token_hash = ?2",
    )
      .bind(ident.user_id, await hashAuthCode("login_unlock", ident.user_id, code))
      .first<{ id: string; expires_at: number; used_at: number | null }>());
  if (!ident || !row || row.used_at !== null || row.expires_at <= now) {
    if (attempt >= SIGNUP_CODE_RISK_THRESHOLD) await burnCode();
    return c.json({ error: "invalid_code" }, 422);
  }
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_code" }, 422);
  const ip = c.req.header("CF-Connecting-IP");
  await c.env.DB.batch([
    // The code arrived by email: it also counts as confirmation for anyone who had not confirmed yet.
    c.env.DB.prepare(
      "UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1",
    ).bind(ident.user_id),
    c.env.DB.prepare("DELETE FROM auth_login_risk WHERE risk_key IN (?1, ?2, ?3)").bind(
      await accountLockKey(normEmail),
      codeRiskKey,
      await loginRiskKey(normEmail, ip),
    ),
  ]);
  await startSession(c, ident.user_id);
  const user = await fetchUser(c.env.DB, ident.user_id);
  const claims = await claimAndListThemes(c.env.DB, ident.user_id, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

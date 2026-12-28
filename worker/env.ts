// worker/env.ts: Worker bindings (see wrangler.toml) and the per-request context.

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_ENV: string;
  // Workers AI is a platform binding, with no external key. Optional in the harness/dev so the route fails closed
  // when not configured.
  AI?: Ai;
  ASSISTANT_V2?: string;
  ASSISTANT_V2_USERS?: string;
  ASSISTANT_BUDGET_ENFORCED?: string;
  ASSISTANT_DAILY_NEURONS?: string;
  ASSISTANT_USER_DAILY_NEURONS?: string;
  ASSISTANT_FREE_TRIAL_USES?: string;
  ASSISTANT_FREE_USER_DAILY_NEURONS?: string;
  /** Web push for the daily reminder (#73): public VAPID key (base64url, uncompressed point). */
  VAPID_PUBLIC_KEY?: string;
  /** Secret: the private VAPID key as JWK. Without both, the web does not offer the reminder. */
  VAPID_PRIVATE_JWK?: string;
  ASSISTANT_MONTHLY_SEARCHES?: string;
  /** "1" offers web search to the Assistant; off by default. */
  ASSISTANT_WEB_SEARCH?: string;
  ASSISTANT_MONTHLY_STEPS?: string;
  /** "1" = one-sentence acknowledgement in seconds before planning. */
  ASSISTANT_QUICK_ACK?: string;
  /** "glm" switches the Assistant back to the previous model profile; absent uses DeepSeek. */
  ASSISTANT_MODELS?: string;
  ASSISTANT_FILES?: R2Bucket;
  ASSISTANT_WORKFLOW?: Workflow<{ userId: string; runId: string; generation: number }>;
  ASSISTANT_COORDINATOR?: DurableObjectNamespace;
  ASSISTANT_ACCOUNT_BUDGET?: DurableObjectNamespace;
  ASSISTANT_AI_REMOTE?: string;
  ASSISTANT_REMOTE_BUDGET?: Fetcher;
  // Stripe stays only in the Worker. The Price ID is not a secret; both keys are Workers Secrets.
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_ASSISTANT_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_ANNUAL_PRICE_ID?: string;
  STRIPE_ASSISTANT_GBP_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_GBP_ANNUAL_PRICE_ID?: string;
  STRIPE_ASSISTANT_EUR_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_EUR_ANNUAL_PRICE_ID?: string;
  STRIPE_ASSISTANT_USD_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_USD_ANNUAL_PRICE_ID?: string;
  // RevenueCat: public keys for the native SDK, secret key only in the Worker, and the webhook secret.
  REVENUECAT_IOS_PUBLIC_KEY?: string;
  REVENUECAT_ANDROID_PUBLIC_KEY?: string;
  /** "off" hides the purchase on iOS. Absent follows the keys. Android ignores it. */
  REVENUECAT_IOS_PURCHASES?: string;
  REVENUECAT_SECRET_KEY?: string;
  /**
   * Emails of the internal accounts (Play license testers), comma separated. Only they unlock Premium with a Google
   * Play test purchase in production.
   */
  PLAY_TEST_PURCHASERS?: string;
  /** Team domains (with subdomains), comma separated: internal accounts in the metrics. */
  INTERNAL_EMAIL_DOMAINS?: string;
  /** Email of the account with the moderator role; also receives internal notices. Absent = no internal area. */
  MOD_EMAIL?: string;
  REVENUECAT_WEBHOOK_AUTH?: string;
  REVENUECAT_IOS_MONTHLY_PRODUCT_ID?: string;
  REVENUECAT_IOS_ANNUAL_PRODUCT_ID?: string;
  REVENUECAT_ANDROID_MONTHLY_PRODUCT_ID?: string;
  REVENUECAT_ANDROID_ANNUAL_PRODUCT_ID?: string;
  // Optional general search for the Assistant. The query is always generalized in the Worker.
  BRAVE_SEARCH_API_KEY?: string;
  // Step-by-step trace (model decision → tool → args → result) in the Worker logs, never the person's content.
  // Absent in production; "1" turns it on in dev/staging for debugging.
  ASSISTANT_DEBUG_TRACE?: string;
  // Test/dev escape hatch only: production and staging always run the semantic preflight.
  ASSISTANT_PREFLIGHT?: string;
  // Compatibility with previous deploys: used only as a fallback for the monthly cycle.
  STRIPE_ASSISTANT_PRICE_ID?: string;
  // Optional: absent in local dev (see .dev.vars.example), so the flows degrade on purpose (email becomes
  // console.log; captcha is skipped) instead of breaking.
  EMAIL?: SendEmail; // Cloudflare Email Service; absent in local dev to simulate sending
  EMAIL_FROM_ADDRESS?: string; // address on the domain enabled in Email Sending
  APP_URL?: string; // public base for email links; absent → http://localhost:8787
  TURNSTILE_SECRET_KEY?: string; // Turnstile secret: sign-up + risky login
  GOOGLE_CLIENT_ID?: string; // audience accepted in Google Identity Services ID tokens
  GOOGLE_CLIENT_IDS?: string; // extra audiences for Google login (e.g. iOS client), comma separated
  GOOGLE_CLIENT_SECRET?: string; // Calendar OAuth code exchange
  GOOGLE_TOKEN_KEK?: string; // base64 of 32 bytes; encrypts Calendar refresh tokens
  CALENDAR_LINK_KEK?: string; // secret (never var): base64 of 32 bytes; encrypts signed calendar links (#75)
  // Sign in with Apple. The iOS app needs no configuration (the audience is the bundle id); the web needs the
  // Services ID. Team, key and .p8 are only for exchanging the code and revoking access when the account is
  // deleted; without them login works and nothing is stored.
  APPLE_SERVICES_ID?: string;
  APPLE_TEAM_ID?: string;
  /** SHA-256 of the Play signing certificate, comma separated (#87). Not a secret. */
  ANDROID_APP_SIGNING_SHA256?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string; // contents of AuthKey_<id>.p8 (PEM)
  // EDGE rate limit (see wrangler.toml). Absent in local dev, so the middleware falls back to the in-memory Map.
  RL_LOGIN?: RateLimit;
  RL_REGISTER?: RateLimit;
  // The only route where the SERVER goes out to fetch an address chosen by the requester (/agenda/ics/fetch).
  // Without the binding, the cap counted per isolate, and this is exactly where counting for real matters: each
  // call is a trip to the network on our behalf.
  RL_ICS_FETCH?: RateLimit;
  RL_ASSISTANT?: RateLimit;
  // CONTENT encryption on the server (docs/ENCRYPTION.md, 'server' regime): root KEK as base64 of 32 bytes. It
  // wraps the DEK per (user_id, scope) and never encrypts content directly. In production it goes in via `wrangler
  // secret put CONTENT_KEK` (never in wrangler.toml, never in D1). ABSENT in local dev without the secret, so
  // encryption is OFF and everything stays plaintext (worker/lib/contentCrypto.ts), same pattern as the other
  // optionals above (email becomes console.log, captcha is skipped).
  CONTENT_KEK?: string;
  // PUBLIC key of the rescue pair (migrations/0045_kek_rescue.sql), SPKI in base64, RSA-OAEP 3072. It is NOT a
  // secret, so it lives in [vars] in wrangler.toml, versioned on purpose: you can see by reading the repository
  // which rescue key is in force, and swapping it becomes a visible commit. It only CLOSES the envelope: the
  // matching private key never touches Cloudflare (scripts/generate-rescue-key.mjs). Absent = a new DEK is born
  // without the second wrapped envelope; encryption works the same, just without a safety net.
  CONTENT_KEK_RESCUE_PUB?: string;
  // Fingerprint (16 hex of the SHA-256 of the public key above) saved along with each rescue envelope. Without it,
  // swapping the rescue key would leave rows closed by different keys with no way to tell which private key opens
  // which, and "try both" is not a rescue procedure.
  CONTENT_KEK_RESCUE_FP?: string;
  // Protects the activation of mandatory encryption (POST /api/admin/crypto/activate,
  // worker/routes/adminCrypto.ts): an OPERATOR secret, not a user one. It does not go through session/cookie, only
  // a header compared in constant time (worker/lib/safeEqual.ts). Absent = the route never authorizes anything
  // (fail-closed), same pattern as the other optional secrets above.
  CRYPTO_ADMIN_SECRET?: string;
  // Encryption backfill Workflow (docs/ENCRYPTION.md, item D): fires only via `wrangler workflows trigger`, with no
  // public HTTP route (worker/workflows/cryptoBackfill.ts).
  BACKFILL_WORKFLOW?: Workflow<unknown>;
  // Founder Batch 2027 (worker/founder). All via `wrangler secret put`, never in [vars].
  /** "1" turns it on; "preview" shows the pages with a notice and no banner; anything else turns it off. */
  FOUNDER_BATCH_ACTIVE?: string;
  FOUNDER_PIX_KEY?: string;
  /** Ready-made BR Code; only valid if the CRC checks out and the amount is 79.00. */
  FOUNDER_PIX_BRCODE?: string;
  FOUNDER_PIX_NAME?: string;
  FOUNDER_PIX_CITY?: string;
  /** Payment Links (https://buy.stripe.com/...). */
  FOUNDER_STRIPE_BRL_URL?: string;
  FOUNDER_STRIPE_USD_URL?: string;
  FOUNDER_SUPPORT_EMAIL?: string;
  /** Protects POST /api/admin/founder/wave. Absent = the route does not exist. */
  FOUNDER_ADMIN_SECRET?: string;
  /** Signs the unsubscribe links. Absent = unsubscribe is refused and no send goes out. */
  MARKETING_UNSUB_SECRET?: string;
}

/** Cloudflare Rate Limiting binding (edge-backed): counts across the whole edge, not per isolate. */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Per-request derived variables, injected by the auth middleware. */
export interface Vars {
  // userId is guaranteed by the routes behind requireAuth (CONTRACTS §9: scope in every query).
  userId: string;
}

export type AppBindings = { Bindings: Env; Variables: Vars };

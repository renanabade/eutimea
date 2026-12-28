import { nativeAuthRoutes } from "./routes/nativeAuth";
// worker/index.ts: ONE Worker: API under /api/*, everything else delegated to Static Assets (SPA). ARCHITECTURE.md
// §3: no Pages "advanced mode" _worker.js.

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { SECURITY_TXT } from "./securityTxt";
import { androidAssetLinks, appleAppSiteAssociation } from "./appLinks";
import { csrf } from "hono/csrf";
import type { AppBindings, Env } from "./env";
import { requireAuth } from "./middleware/auth";
import { requireVerifiedEmail } from "./middleware/requireVerifiedEmail";
import { rateLimit } from "./middleware/ratelimit";
import { authRoutes } from "./routes/auth";
import { authResetRoutes } from "./routes/authReset";
import { completionRoutes } from "./routes/completion";
import { todayPrioritiesRoutes } from "./routes/todayPriorities";
import { statisticsRoutes } from "./routes/statistics";
import { categoryRoutes } from "./routes/categories";
import { sourceRoutes } from "./routes/sources";
import { agendaRoutes } from "./routes/agenda";
import { agendaSyncRoutes } from "./routes/agendaSync";
import { writingSyncRoutes } from "./routes/writingSync";
import { organizationSyncRoutes } from "./routes/organizationSync";
import { scenarioRoutes } from "./routes/scenarios";
import { writingRoutes } from "./routes/writing";
import { suggestionRoutes } from "./routes/suggestions";
import { supportRoutes, publicSupportRoutes } from "./routes/support";
import { modRoutes } from "./routes/mod";
import { waitlistRoutes } from "./routes/waitlist";
import { requireMod } from "./middleware/requireMod";
import { keyRoutes } from "./routes/keys";
import { shareRoutes } from "./routes/share";
import { shareRequestRoutes } from "./routes/shareRequests";
import { friendRoutes, friendPreviewRoutes } from "./routes/friends";
import { encBackfillRoutes } from "./routes/encBackfill";
import { adminCryptoRoutes } from "./routes/adminCrypto";
import { ContentCryptoUnavailableError } from "./lib/contentCrypto";
import { serverTiming } from "./lib/serverTiming";
import { googleCalendarRoutes } from "./routes/googleCalendar";
import { billingRoutes, billingWebhookRoutes } from "./routes/billing";
import { inferPriceCountry, priceForCountry } from "../shared/pricing";
import { ipCountry } from "./lib/priceCountry";
import { nativePurchaseRoutes, nativePurchaseWebhookRoutes } from "./routes/nativePurchases";
import { reconcileNativePurchases } from "./lib/nativePurchases";
import { financeRoutes } from "./routes/finance";
import { taskRoutes } from "./routes/tasks";
import { listRoutes } from "./routes/list";
import { shoppingRoutes } from "./routes/shopping";
import { readingRoutes } from "./routes/reading";
import { rhythmRoutes } from "./routes/rhythm";
import { cycleRoutes } from "./routes/cycle";
import { workoutRoutes } from "./routes/workout";
import { academicRoutes } from "./routes/academic";
import { noteRoutes } from "./routes/note";
import { runPushReminders } from "./pushReminders";
import { pushRoutes } from "./routes/push";
import { notificationMuteRoutes } from "./routes/notificationMutes";
import { assistantRoutes } from "./routes/assistant";
import { metricRoutes } from "./routes/metrics";
import { runAllGoogleCalendarSyncs } from "./lib/googleCalendar";
import { runDueSubscriptions } from "./lib/calendarSubscriptions";
import { calendarSubscriptionRoutes } from "./routes/calendarSubscriptions";
import { legalFallback } from "./legalFallback";
import { calendarFeedPublicRoutes, calendarFeedRoutes } from "./routes/calendarFeeds";
import { founderAdminRoutes, founderPageRoutes, founderPublicRoutes } from "./founder/routes";
export { CryptoBackfillWorkflow } from "./workflows/cryptoBackfill";

const app = new Hono<AppBindings>();

// --- Global security (every response, including the SPA) ---
// secureHeaders already enables by default HSTS, X-Content-Type-Options: nosniff, X-Frame-Options, Referrer-Policy
// and removes X-Powered-By. We strengthen framing protection against clickjacking. CSP is now ENFORCED (no longer
// Report-Only): scripts only from 'self' + the HASH of the inline anti-flash script + Turnstile. The HASH LOCKS the
// inline <script> of index.html and lives in TWO places: here and in public/_headers (the Worker pages use this
// one; CF's direct assets use the other). If one character of the script changes, both must change together,
// otherwise boot is blocked on only one half of the site, which happened on 2026-08-30, with /login and /app always
// opening in light mode. Sentinel that checks both: tests/api-cache.test.ts. Without 'unsafe-inline' in script,
// injected XSS does not execute. styleSrc keeps 'unsafe-inline' (theme styles + Turnstile). Turnstile (/signup
// captcha) needs challenges.cloudflare.com in script/frame/connect/img.
const ANTIFLASH_HASH = "'sha256-rIfXANXhVWocuL7aMI6YFdn7vn0OqdlUiO7O8Yaa8oQ='";
const TURNSTILE = "https://challenges.cloudflare.com";
const GOOGLE_IDENTITY = "https://accounts.google.com";
app.use(
  "*",
  secureHeaders({
    // GIS uses a popup + postMessage to return the ID token. `same-origin` separates the contexts and can leave the
    // window blank after the account is chosen.
    crossOriginOpenerPolicy: "same-origin-allow-popups",
    xFrameOptions: "DENY",
    // The Google button iframe needs the Origin in the Referer: with no-referrer GIS answers 400 ("origin is not
    // allowed"). Outside the site only the origin goes out, never the path.
    referrerPolicy: "strict-origin-when-cross-origin",
    permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      scriptSrc: ["'self'", ANTIFLASH_HASH, TURNSTILE, GOOGLE_IDENTITY],
      // GIS injects its own stylesheet (accounts.google.com/gsi/style) to draw the button. Without the origin here
      // the CSP blocks that <link> and "sign in with Google" shows up without Google's styling: an error visible in
      // the production console since the button has existed.
      styleSrc: ["'self'", "'unsafe-inline'", GOOGLE_IDENTITY],
      imgSrc: ["'self'", "data:", TURNSTILE],
      connectSrc: ["'self'", TURNSTILE, GOOGLE_IDENTITY],
      fontSrc: ["'self'"],
      frameSrc: [TURNSTILE, GOOGLE_IDENTITY],
    },
  }),
);

// CSRF: blocks cross-origin POST/PATCH/DELETE with a form content-type. Our API is JSON (which a cross-site <form>
// cannot forge) + SameSite=Lax: this is defense in depth.
const csrfGuard = csrf();
// The return from Sign in with Apple on the web is a form_post from appleid.apple.com: the route protects itself
// with the state in a cookie, the nonce and Apple's signature on the identity token (routes/auth.ts). The
// "one-click" unsubscribe (RFC 8058) comes from the email provider without Origin; the signed token in the link is
// what authenticates (worker/founder/routes.ts).
const CSRF_EXEMPT = new Set(["/api/auth/apple/callback", "/api/public/unsubscribe"]);
app.use("*", (c, next) => (CSRF_EXEMPT.has(c.req.path) ? next() : csrfGuard(c, next)));

// Unhandled error → detailed log on the server, OPAQUE response to the client (does not leak stack or structure).
// HTTPException (validation, csrf) keeps its own status/body.
//
// ContentCryptoUnavailableError (docs/ENCRYPTION.md, item A/B): encryption is mandatory (or this account already
// has encrypted content) and the key is not available NOW. It becomes a 503 with a STABLE error: never a generic
// 500, never a 200 with an empty field. The client shows that the data was not deleted and never lets the person
// think they lost content.
app.onError((err, c) => {
  // Invalid JSON body: Hono's validator throws a 400 with plain text; we return stable JSON.
  if (err instanceof HTTPException && err.status === 400 && err.message === "Malformed JSON in request body") {
    return c.json({ error: "invalid_json" }, 400);
  }
  if (err instanceof HTTPException) return err.getResponse();
  if (err instanceof ContentCryptoUnavailableError) {
    return c.json({ error: "encrypted_content_unavailable" }, 503);
  }
  console.error("unhandled_error", err);
  return c.json({ error: "internal" }, 500);
});

// --- API ------------------------------------------------------------------------------
const api = new Hono<AppBindings>();

// Server-Timing on every API response: db (with the number of queries), decrypt and total (#47).
api.use("*", serverTiming());

// API data depends on the session and changes through narrow mutations. No /api response may be reused by the
// browser/CDN HTTP cache: the client already has TanStack Query's aware cache and invalidates it by key (CONTRACTS
// section 10).
api.use("*", async (c, next) => {
  await next();
  // The calendar feed (#75) is read by other apps every hour and defines its own private cache.
  if (c.req.path.startsWith("/api/calendar-feed/") && c.res.status === 200) return;
  c.header("Cache-Control", "no-store");
});

// Health check: public, useful for the deploy smoke test.
api.get("/health", (c) => c.json({ ok: true, env: c.env.APP_ENV }));

// Calendar subscription link (#75): public, the token is the credential. Per-IP cap against token scanning;
// calendar apps fetch at most once an hour.
api.use("/calendar-feed/*", rateLimit("calendar_feed", 60, 60_000));
api.route("/calendar-feed", calendarFeedPublicRoutes);

// Premium price for those who do not have an account yet (landing): the country comes from the IP. Without a useful
// IP, the client breaks the tie with its own time zone and language (`source: "default"`).
api.get("/pricing", (c) => {
  const country = inferPriceCountry({ ip: ipCountry((n) => c.req.header(n)) });
  const { monthly_price_id: _m, annual_price_id: _a, ...price } = priceForCountry(country);
  return c.json({ ...price, country: country ?? null, source: country ? "ip" : "default" });
});

// Stripe signs the raw body and has no session. The route authorizes itself exclusively by the signature.
api.route("/billing", billingWebhookRoutes);
api.route("/native-purchases", nativePurchaseWebhookRoutes);

// Auth: public (register/login/me/logout do their own session control). Rate limit ONLY here: these are the
// sessionless endpoints where brute force/enumeration pays off. Per-isolate = partial protection (see
// middleware/ratelimit.ts); production adds a WAF rule.
api.use("/auth/login", rateLimit("login", 10, 60_000, "RL_LOGIN"));
api.use("/auth/google", rateLimit("google_login", 10, 60_000, "RL_LOGIN"));
api.use("/auth/apple", rateLimit("apple_login", 10, 60_000, "RL_LOGIN"));
api.use("/auth/apple/link", rateLimit("apple_link", 10, 60_000, "RL_LOGIN"));
api.use("/auth/verify/signup/resend", rateLimit("signup-resend", 3, 60_000, "RL_LOGIN"));
api.use("/auth/verify/signup/confirm", rateLimit("signup-confirm", 10, 60_000, "RL_LOGIN"));
api.use("/auth/register", rateLimit("register", 5, 60_000, "RL_REGISTER"));
api.use("/auth/unlock/resend", rateLimit("unlock-resend", 3, 60_000, "RL_LOGIN"));
api.use("/auth/unlock/confirm", rateLimit("unlock-confirm", 10, 60_000, "RL_LOGIN"));
// reset is tighter: request sends an email (costs reputation/quota) and confirm is where someone would probe for
// tokens.
api.use("/auth/reset/request", rateLimit("reset_request_edge", 10, 60_000, "RL_LOGIN"));
api.use("/auth/reset/request", rateLimit("reset_request", 3, 300_000));
api.use("/auth/reset/confirm", rateLimit("reset_confirm", 5, 300_000));
// /keys (Slice A of the reset with recovery code): same risk family as /confirm: no session, probeable by token.
// Same cap.
api.use("/auth/reset/keys", rateLimit("reset_keys", 5, 300_000));
// Reset by code (app): the request sends an email; keys/confirm keep a per-email guess counter in the database
// itself, and this per-IP cap holds back anyone sweeping many emails.
api.use("/auth/reset/code/request", rateLimit("reset_code_request", 3, 60_000, "RL_LOGIN"));
api.use("/auth/reset/code/keys", rateLimit("reset_code_keys", 10, 60_000, "RL_LOGIN"));
api.use("/auth/reset/code/confirm", rateLimit("reset_code_confirm", 10, 60_000, "RL_LOGIN"));
// Account management / email confirmation (logged in, but without an injected session here: each route resolves it
// by hand): password change and sending a confirmation also have a cost, so they are limited.
api.use("/auth/password", rateLimit("password_change", 5, 300_000));
api.use("/auth/verify/request", rateLimit("verify_request", 3, 300_000));
api.use("/auth/verify/confirm", rateLimit("verify_confirm", 10, 300_000));
// Exporting data is a RIGHT (LGPD art. 18 / GDPR art. 20) and the Privacy Policy promises "at any time": it is not
// behind a confirmed email or a request cap. A rateLimit here was tried and REMOVED: `rateLimit` keys by IP
// (worker/middleware/ratelimit.ts), and on a shared address (home, office, café, carrier with CGNAT) one person
// exporting would lock another out of a right. The abuse case does not hold either: for the dump to be expensive
// someone must have put the data there first, so a throwaway account has nothing to export. If a cap is ever needed
// here, it must be PER ACCOUNT, not per IP: that is a different change.
api.route("/auth/reset", authResetRoutes);
api.use("/auth/native/*", rateLimit("native-auth", 10, 60000, "RL_LOGIN"));
api.route("/auth/native", nativeAuthRoutes);
api.route("/auth", authRoutes);

// Everything below requires a session; the middleware injects c.var.userId (scope in every query).
api.use("/completion/*", requireAuth);
api.route("/completion", completionRoutes);
api.use("/today-priorities/*", requireAuth);
api.route("/today-priorities", todayPrioritiesRoutes);
api.use("/statistics/*", requireAuth);
api.route("/statistics", statisticsRoutes);

api.use("/categories/*", requireAuth);
api.route("/categories", categoryRoutes);

api.use("/sources/*", requireAuth);
api.route("/sources", sourceRoutes);

api.use("/list/*", requireAuth);
api.route("/list", listRoutes);

api.use("/shopping/*", requireAuth);
api.route("/shopping", shoppingRoutes);
api.use("/reading/*", requireAuth);
api.route("/reading", readingRoutes);
api.use("/rhythm/*", requireAuth);
api.route("/rhythm", rhythmRoutes);
api.use("/cycle/*", requireAuth);
api.route("/cycle", cycleRoutes);
api.use("/workout/*", requireAuth);
api.route("/workout", workoutRoutes);
api.use("/academic/*", requireAuth);
api.route("/academic", academicRoutes);
api.use("/note/*", requireAuth);
api.route("/note", noteRoutes);

api.use("/agenda/*", requireAuth);
api.route("/agenda/sync", agendaSyncRoutes);
api.use("/writing/*", requireAuth);
api.route("/writing/sync", writingSyncRoutes);
api.use("/organization/*", requireAuth);
api.route("/organization/sync", organizationSyncRoutes);
// BRINGING IN an outside calendar requires a confirmed email; TAKING OUT your own does not. `ics/fetch` is the only
// place in the product where the server goes out to fetch an address chosen by the requester: that is the vector
// that motivates the gate. `preview` is included because the gate has to be at the DOOR: if only the import were
// blocked, the person would pick the file, wait, check the list and only then hit the wall. `ics/export` is
// deliberately OUT (it used to be a wildcard and caught it too): taking your own data out never asks for proof: it
// does not go out to the network, does not write, and a throwaway account has no events to export. The rule:
// bringing something in from outside requires confirmation, taking yours out does not.
api.use("/agenda/ics/preview", requireVerifiedEmail);
api.use("/agenda/ics/fetch", requireVerifiedEmail);
api.use("/agenda/ics/import", requireVerifiedEmail);
// Fetching the public calendar link is the only route that makes the server go out to a user-chosen address. The
// host screening already lives in shared/calendarLink.ts; the cap here is against repetition: nobody imports their
// iPhone calendar six times a minute.
api.use("/agenda/ics/fetch", rateLimit("ics_fetch", 6, 60_000, "RL_ICS_FETCH"));
api.route("/agenda", agendaRoutes);

// The native OAuth callback comes back through the Browser, which does not share the WebView's HttpOnly cookie.
// Only the typed native state crosses without a session; the route consumes the state from D1 and links exclusively
// to the user_id already saved at the authenticated start. The web callback keeps requireAuth.
api.use("/google-calendar/*", (c, next) => {
  if (c.req.path === "/api/google-calendar/callback" && c.req.query("state")?.startsWith("native.")) return next();
  return requireAuth(c, next);
});
// Connect and sync talk to the Google API on behalf of the account. `/status` stays outside: it only reports, and
// the screen needs it to know what to say.
api.use("/google-calendar/connect", requireVerifiedEmail);
api.use("/google-calendar/sync", requireVerifiedEmail);
api.route("/google-calendar", googleCalendarRoutes);
// Subscribing and refreshing fetch an outside link on behalf of the account: they require a confirmed email, like
// import by link. The list stays open so the screen can show the state.
api.use("/calendar-subscriptions/*", requireAuth);
api.use("/calendar-subscriptions", requireAuth);
api.on("POST", ["/calendar-subscriptions", "/calendar-subscriptions/*"], requireVerifiedEmail);
api.on("POST", "/calendar-subscriptions", rateLimit("calendar_subscribe", 6, 60_000, "RL_ICS_FETCH"));
api.route("/calendar-subscriptions", calendarSubscriptionRoutes);
// Exporting by link is free and has no email gate: it is taking your own data to another app.
api.use("/calendar-feeds/*", requireAuth);
api.use("/calendar-feeds", requireAuth);
api.route("/calendar-feeds", calendarFeedRoutes);

// Swappable routines (routine profiles): CRUD + switching the active one (worker/routes/scenarios.ts).
api.use("/scenarios/*", requireAuth);
api.route("/scenarios", scenarioRoutes);

api.route("/writing", writingRoutes);

// CONSOLIDATED encryption backfill (docs/ENCRYPTION.md, worker/routes/encBackfill.ts): converts, in a single call,
// ALL Class C tables of the authenticated account that are still plaintext (enc=0).
api.use("/enc/*", requireAuth);
api.route("/enc", encBackfillRoutes);

// Activation of mandatory encryption (docs/ENCRYPTION.md, item A): OPERATOR route, protected by its own secret
// (CRYPTO_ADMIN_SECRET), NEVER by an account session (worker/routes/adminCrypto.ts). Rate limit: same risk family
// as /auth/reset (no session, probeable by brute force).
api.use("/admin/crypto/*", rateLimit("admin_crypto", 10, 300_000));
api.route("/admin/crypto", adminCryptoRoutes);

// Waitlist for the mobile app (/app): PUBLIC, no session (worker/routes/waitlist.ts). The cap is deliberately
// LOOSE: Turnstile is what defends against bots here, and this limit is only against floods. `rateLimit` keys by
// IP, and the page was made to receive people coming from social media ON THEIR PHONES: behind carrier CGNAT, a
// whole neighborhood shares one address. A tight cap (3, like password reset) would lock out real people on a peak
// day, exactly when the list matters most. 20 in 5 minutes holds back scripts without catching anyone real.
api.use("/waitlist", rateLimit("waitlist", 20, 300_000));
// the follow-up to the confirmation ("which phone?") is a pure UPDATE, but it is still a sessionless write: same
// cap.
api.use("/waitlist/platform", rateLimit("waitlist_platform", 20, 300_000));
api.route("/waitlist", waitlistRoutes);

api.use("/suggestions/*", requireAuth);
api.route("/suggestions", suggestionRoutes);

api.use("/public/support/*", rateLimit("public_support", 10, 300_000));
api.route("/public/support", publicSupportRoutes);

// Founder Batch 2027 (worker/founder): banner and unsubscribe are public; triggering the waves is an operator
// route, protected by FOUNDER_ADMIN_SECRET.
api.use("/public/unsubscribe", rateLimit("unsubscribe", 30, 300_000));
api.route("/public", founderPublicRoutes);
api.use("/admin/founder/*", rateLimit("admin_founder", 10, 300_000));
api.route("/admin/founder", founderAdminRoutes);

api.use("/support/*", requireAuth);
api.route("/support", supportRoutes);

// Internal tools: session + mod role, with no link in the common navigation.
api.use("/mod/*", requireAuth);
api.use("/mod/*", requireMod);
api.route("/mod", modRoutes);

// Encryption-at-rest keys (worker/routes/keys.ts): envelopes that only the CLIENT opens.
api.use("/keys/*", requireAuth);
api.use("/keys", requireAuth);

api.use("/billing/*", requireAuth);
// Subscribing creates a real Stripe CUSTOMER and CHARGE with the account email. Without confirmation, that email
// proves nothing: the receipt, the statement and the renewal notice leave from here and land in someone else's
// inbox, and what comes back is a chargeback and support, not a sale. `/billing/status` stays outside because the
// screen needs it to know what to say (including to offer the confirmation).
api.use("/billing/checkout", requireVerifiedEmail);
api.use("/billing/portal", requireVerifiedEmail);
api.route("/billing", billingRoutes);
api.use("/native-purchases/*", requireAuth);
api.route("/native-purchases", nativePurchaseRoutes);
// Finance. requireAuth FIRST: each group mounts its own, and without it `c.var.userId` arrives undefined: the route
// would not even leak (the bind fails), but the feature gate must never be the ONLY door. Authentication and
// authorization are two layers, in that order.
api.use("/finance/*", requireAuth);
// The plan check lives INSIDE each route (402 without a plan) and not here, on purpose: this way it speaks the same
// language as the screen (`premium_required` + the feature) and data never disappears for lack of it.
api.route("/finance", financeRoutes);
api.use("/tasks/*", requireAuth);
api.route("/tasks", taskRoutes);
api.use("/assistant/*", requireAuth);
api.use("/assistant/chat", rateLimit("assistant", 12, 60_000, "RL_ASSISTANT"));
api.use("/assistant/chat/stream", rateLimit("assistant", 12, 60_000, "RL_ASSISTANT"));
api.use("/assistant/attachments/inspect", rateLimit("assistant_file_inspect", 6, 60_000, "RL_ASSISTANT"));
// Each Assistant message spends real inference, and the five card-free uses are exactly what a throwaway account
// harvests for free: that is the vector this gate exists to block. Only `/chat` closes: status, onboarding and
// preferences stay open, because the screen uses them to explain what is missing instead of showing a wall.
api.use("/assistant/chat", requireVerifiedEmail);
api.use("/assistant/chat/stream", requireVerifiedEmail);
api.route("/assistant", assistantRoutes);
api.use("/push/*", requireAuth);
api.route("/push", pushRoutes);
api.use("/notifications/*", requireAuth);
api.route("/notifications", notificationMuteRoutes);
api.use("/metrics/*", requireAuth);
api.route("/metrics", metricRoutes);
api.route("/keys", keyRoutes);

// Sharing a source between accounts (worker/routes/share.ts). The owner-side routes live under /sources/:id/*
// (already covered by the requireAuth of /sources/*); the guest-side ones under /invites/* (accepting requires a
// session: that is the step that closes the growth loop). The PUBLIC invitation preview (/invite-preview/*) does
// NOT require a session (it validates the token before offering sign-up on the logged-out screen, finding #24), but
// is rate-limited: it is a sessionless endpoint where probing tokens would pay off.
api.use("/invite-preview/*", rateLimit("invite_preview", 30, 60_000));
api.use("/invites/*", requireAuth);
api.route("/", shareRoutes);
// Sharing with a friend: the owner side lives under /sources/:id/*, the recipient side requires a session here.
api.use("/share-requests/*", requireAuth);
api.route("/", shareRequestRoutes);
// Friends: the invitation preview is public (logged-out screen), rate-limited like the list one.
api.use("/friend-preview/*", rateLimit("invite_preview", 30, 60_000));
api.route("/friend-preview", friendPreviewRoutes);
api.use("/friends/*", requireAuth);
api.route("/friends", friendRoutes);

app.route("/api", api);

// 404 only for API calls; non-/api routes fall through to the assets (SPA fallback in wrangler.toml).
app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

// --- Static Assets (SPA) ---
// The SPA fallback belongs HERE, not in wrangler.toml (there it is `not_found_handling = "none"`). Reason: with the
// automatic fallback, EVERY path answered 200 with index.html, including garbage like /page-that-does-not-exist.
// That is a "soft 404": the search engine gets 200 on a URL that does not exist, wastes crawling and muddles
// canonicalization. Here a known path stays 200 and an unknown one answers a REAL 404, with the same HTML, so the
// person still sees the app render; only the status changes.

/**
 * Exact paths the client knows how to render: mirrors src/app/AuthGate.tsx + src/app/router.tsx. A new client route
 * goes in HERE too, otherwise it answers 404 (renders, but drops from the index).
 */
const CLIENT_PATHS = new Set([
  // public (AuthGate, before /me)
  "/",
  "/pt",
  "/en",
  "/es",
  "/privacy",
  "/terms",
  "/support",
  "/delete-account",
  "/changelog",
  "/app",
  "/reset-password",
  "/verify-email",
  "/login",
  "/signup",
  "/welcome",
  "/native-auth",
  // logged-in app (router.tsx)
  // /scott: old link to the sample routine (removed); the router redirects to Today.
  "/areas",
  "/now",
  "/settings",
  "/calendar",
  "/tasks",
  "/history",
  "/writing",
  "/scott",
  "/mod",
  "/assistant",
  "/finance",
  "/reading",
  "/rhythm",
  "/statistics",
  "/onboarding",
  // pt aliases from the router
  "/agenda",
  "/escrever",
  "/historico",
  // old paths the router redirects (2026-11 redesign)
  "/calendar-feeds",
  "/lists",
  "/shopping",
]);

/** Routes with a parameter: /invite/:token, /friend/:token, /areas/:categoryId, /source/:sourceId. */
const CLIENT_PREFIXES = ["/invite/", "/friend/", "/areas/", "/source/"];

/**
 * The ONLY ones that should be indexed: the same as in public/sitemap.xml. All the rest serves the same HTML behind
 * a session: indexing it would publish N duplicates of the landing.
 */
// /changelog is included: it is the only one with recurring NEW content, and it is what brings the crawler back.
// /novidades is deliberately left out: it is an alias, and indexing both would publish a duplicate. /app is
// included: it is the public answer to a question people ask search engines ("tem app do eutimea?"). Its own page,
// its own content: not a duplicate of anything. /pt, /en and /es: the landing in each language, with its own
// address for each region's search engine.
const INDEXABLE = new Set([
  "/",
  "/pt",
  "/en",
  "/es",
  "/privacy",
  "/terms",
  "/support",
  "/delete-account",
  "/changelog",
  "/app",
]);

/** Landing per language: <html lang>, og:locale and the alternate hreflangs (index.html) only apply to these. */
const LANDING_LOCALES: Record<string, { lang: string; ogLocale: string }> = {
  "/pt": { lang: "pt", ogLocale: "pt_BR" },
  "/en": { lang: "en", ogLocale: "en_US" },
  "/es": { lang: "es", ogLocale: "es_ES" },
};

/**
 * OWN title/description for the public pages that are not the landing.
 *
 *  The <head> of index.html is STATIC: the same bytes for every path. Without this, /privacy and /terms inherited
 *  three things from the home page: the landing title, the product description and, worst, `<link rel="canonical"
 *  href="https://eutimea.com/">`, meaning the two pages the sitemap asks to index declared themselves DUPLICATES of
 *  the home page and would drop from the index.
 *
 *  Text in pt (the document language) describing what the page really has: the sections exist in
 *  src/i18n/locales/pt/common.json, under the `privacy.` and `terms.` keys. They are constants of this file, never
 *  user data; if they ever come from outside, escape before interpolating.
 */
const PAGE_META: Record<string, { title: string; description: string }> = {
  "/pt": {
    title: "eutimea — Escolha um hábito. Volte amanhã.",
    description:
      "Crie um hábito, acompanhe sua sequência e consulte o calendário que você já usa. Tarefas e compromissos entram no Hoje. Conta grátis, sem cartão.",
  },
  "/en": {
    title: "eutimea — Choose a habit. Come back tomorrow.",
    description:
      "Create a habit, keep your streak, and check the calendar you already use. Tasks and events show up in Today. Free account, no credit card.",
  },
  "/es": {
    title: "eutimea — Elige un hábito. Vuelve mañana.",
    description:
      "Crea un hábito, sigue tu racha y consulta el calendario que ya usas. Las tareas y los eventos aparecen en Hoy. Cuenta gratis, sin tarjeta.",
  },
  "/privacy": {
    title: "Política de Privacidade — eutimea",
    description:
      "O que a eutimea coleta, com quem seus dados podem ser compartilhados, como são guardados e quais são os seus direitos sobre eles.",
  },
  "/changelog": {
    title: "Novidades — eutimea",
    description: "O que mudou na eutimea, por data. Registro público das mudanças do app.",
  },
  "/app": {
    title: "App para celular — eutimea",
    description:
      "O app Android da eutimea está no Google Play. A versão web funciona no navegador do celular e do computador.",
  },
  "/terms": {
    title: "Termos de Uso — eutimea",
    description:
      "As condições de uso da eutimea: sua conta, seu conteúdo, uso aceitável, encerramento e limites de responsabilidade.",
  },
  // /login and /signup stay out of the index, but with their own title and canonical: without this they declared
  // themselves duplicates of the home page (#89 D12).
  "/login": {
    title: "Entrar — eutimea",
    description: "Entre na sua conta da eutimea para ver o Hoje, o Ritmo semanal e as suas listas.",
  },
  "/signup": {
    title: "Criar conta — eutimea",
    description: "Crie uma conta grátis na eutimea e organize tarefas, hábitos e compromissos no Hoje.",
  },
  "/support": {
    title: "Suporte — eutimea",
    description:
      "Contato do suporte, conta, premium e cobrança, exclusão de dados e onde a eutimea funciona. Abre sem login.",
  },
  "/delete-account": {
    title: "Excluir conta — eutimea",
    description:
      "Como apagar a conta da eutimea e todos os dados dela: dentro do app, em Ajustes, ou por e-mail para o suporte. Abre sem login.",
  },
};

/**
 * Rewrites the static HTML metadata for the requested page.
 *
 *  TEXT replacement, not HTMLRewriter, on purpose: HTMLRewriter only exists in workerd, so the test could not run
 *  this in Node, and this is exactly the kind of thing that fails silently (a regex that does not match = a page
 *  without its own title, nobody notices). tests/seo.test.ts runs against the REAL index.html because of this.
 */
/**
 * index.html carries a static opening so the home page is understandable without JavaScript. The other routes use
 * the same SPA shell, so they remove this part before the response, so that Privacy, Terms or internal screens do
 * not look like duplicates of the landing to crawlers.
 */
function stripHomepageFallback(html: string): string {
  return html.replace(
    /<div id="root">\s*<!-- static-home:start[\s\S]*?<!-- static-home:end -->\s*<\/div>/,
    '<div id="root"></div>',
  );
}

function applyPageMeta(html: string, path: string, meta: { title: string; description: string }): string {
  const canonical = `https://eutimea.com${path}`;
  const landing = LANDING_LOCALES[path];
  const localized = landing
    ? html
        .replace(/<html lang="[^"]*"/, `<html lang="${landing.lang}"`)
        .replace(/(<meta property="og:locale" content=")[^"]*(")/, `$1${landing.ogLocale}$2`)
    : stripHreflang(html);
  return localized
    .replace(/<title>[^<]*<\/title>/, `<title>${meta.title}</title>`)
    .replace(/(<meta name="description" content=")[^"]*(")/, `$1${meta.description}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${meta.title}$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${meta.description}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${meta.title}$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${meta.description}$2`)
    .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${canonical}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${canonical}$2`);
}

/**
 * The per-language alternates describe the landing; on another page they would say it is a translation of the home
 * page.
 */
function stripHreflang(html: string): string {
  return html.replace(/\s*<link rel="alternate" hreflang="[^"]*" href="[^"]*" \/>/g, "");
}

/** A trailing slash does not create a new page: /privacy/ is /privacy (the root stays intact). */
function normalizePath(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function isClientRoute(path: string): boolean {
  return CLIENT_PATHS.has(path) || CLIENT_PREFIXES.some((pre) => path.startsWith(pre) && path.length > pre.length);
}

/**
 * Portuguese aliases of public pages → 301 to the canonical path. Redirect instead of RENDERING at both addresses:
 * without its own PAGE_META, the alias inherited the HOME page's <title> and canonical, meaning it declared itself
 * a duplicate of it and would drop from the index, taking the authority of the right address with it. (The
 * logged-in app aliases, /agenda, /escrever, /historico, already redirect inside the router; these are public, so
 * it happens on the server.)
 */
// #89: pt addresses that people type or that circulated in old links.
const PUBLIC_ALIASES: Record<string, string> = {
  "/novidades": "/changelog",
  "/termos": "/terms",
  "/suporte": "/support",
  "/estatisticas": "/statistics",
  "/financeiro": "/finance",
  "/hoje": "/",
  "/ajustes": "/settings",
};

// RFC 9116: served by the Worker, not as an asset (see worker/securityTxt.ts: a folder with a dot in the name makes
// the assets layer answer 500). Before the catch-all so it does not become an SPA shell. Founder Batch pages:
// Worker HTML, outside the SPA (price and Pix do not go into the native apps).
app.route("/", founderPageRoutes);

app.get("/.well-known/security.txt", (c) =>
  c.text(SECURITY_TXT, 200, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "public, max-age=3600",
  }),
);

// Universal Links and App Links only for invitations. Without configuration they answer 404.
const appLinkHeaders = { "content-type": "application/json", "cache-control": "public, max-age=3600" };
app.get("/.well-known/apple-app-site-association", (c) => {
  const body = appleAppSiteAssociation(c.env);
  return body ? c.body(JSON.stringify(body), 200, appLinkHeaders) : c.notFound();
});
app.get("/.well-known/assetlinks.json", (c) => {
  const body = androidAssetLinks(c.env);
  return body ? c.body(JSON.stringify(body), 200, appLinkHeaders) : c.notFound();
});

app.all("*", async (c) => {
  const url = new URL(c.req.url);
  const path = normalizePath(url.pathname);

  const alias = PUBLIC_ALIASES[path];
  if (alias) return c.redirect(alias, 301);

  // 1) Real file (JS, CSS, font, image, robots.txt, sitemap.xml): passes straight through. The ASSETS Response
  //    comes with IMMUTABLE headers; we re-wrap it in a mutable Response so secureHeaders can apply
  //    CSP/HSTS/X-Frame to the HTML too.
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  if (asset.status !== 404) {
    const res = new Response(asset.body, asset);
    // "/" arrives here as index.html: the document gets CORP, the other assets do not (see below).
    if (res.headers.get("content-type")?.startsWith("text/html"))
      res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return res;
  }

  // 2) Not a file: serve the SPA shell and let the client route.
  const known = isClientRoute(path);
  const shell = await c.env.ASSETS.fetch(new Request(new URL("/index.html", url), { headers: c.req.raw.headers }));
  const status = known ? shell.status : 404;
  const meta = PAGE_META[path];

  // No own metadata: remove the home page's static opening before serving another route.
  if (!meta) {
    const headers = new Headers(shell.headers);
    headers.delete("content-length");
    headers.delete("etag");
    const res = new Response(stripHreflang(stripHomepageFallback(await shell.text())), { status, headers });
    if (!INDEXABLE.has(path)) res.headers.set("X-Robots-Tag", "noindex");
    res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return res;
  }

  // With own metadata: the body changes, so index.html's content-length and etag no longer apply: keeping them
  // would deliver a truncated response / wrong cache.
  const headers = new Headers(shell.headers);
  headers.delete("content-length");
  headers.delete("etag");
  const page = applyPageMeta(stripHomepageFallback(await shell.text()), path, meta);
  const legal = legalFallback(path);
  const res = new Response(legal ? page.replace('<div id="root"></div>', `<div id="root">${legal}</div>`) : page, {
    status,
    headers,
  });
  if (!INDEXABLE.has(path)) res.headers.set("X-Robots-Tag", "noindex");
  // Only on the HTML document (#89 E2): assets and API stay without CORP, because the native app loads them from
  // another origin (capacitor://localhost, https://localhost).
  res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return res;
});

// The Worker runs scheduled tasks every 10 minutes (wrangler.toml · [triggers]): Google Calendar, calendar
// subscriptions, native purchases and web push. Email reminders are off.
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (event.cron === "*/10 * * * *") {
      ctx.waitUntil(runAllGoogleCalendarSyncs(env));
      ctx.waitUntil(
        runDueSubscriptions(env).catch((err) =>
          console.error("calendar_subscriptions_cron_failed", err instanceof Error ? err.name : "unknown"),
        ),
      );
      ctx.waitUntil(reconcileNativePurchases(env));
      ctx.waitUntil(runPushReminders(env).catch((err) => console.error("push_reminders_cron_failed", err)));
    }
  },
};

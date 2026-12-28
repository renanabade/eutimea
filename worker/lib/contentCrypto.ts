// worker/lib/contentCrypto.ts: CONTENT encryption in the Worker, 'server' regime (docs/ENCRYPTION.md).
//
// KEK/DEK envelope: a root KEK (env.CONTENT_KEK, Workers Secret, NEVER in D1) wraps one DEK per (user_id,
// scope='server') stored in `content_keys` (table from 0019, reused: the key design does not change, only WHO holds
// and uses the content key: before only the client, now also the Worker, in its own scope). The field payload
// (title_enc/body_enc etc.) is the SAME format as the e2e regime (see shared/fieldCrypto.ts), only here the
// encryption itself never leaves the Worker.
//
// FAIL CLOSED (pre-production security review, migrations/0024_crypto_state.sql): the absence of CONTENT_KEK alone
// is NOT enough to decide "read/write plaintext". The `env` can vanish without leaving a trace (bad deploy, deleted
// secret, incomplete rotation), and if that happened AFTER encryption was already active, the old behavior
// (silently degrading to plaintext) would recreate exactly the leak this project exists to eliminate. So the
// decision crosses TWO sources: the PERSISTENT STATE in D1 (`app_crypto_state`, survives a deploy without the
// secret) and the PRESENCE of the KEK in the current environment:
//   • state 'off' + KEK absent → legacy: read/write plaintext (the usual behavior).
//   • state 'off' + KEK present → preparation: writes encrypted, does not REQUIRE it yet.
//   • state 'active' + KEK present → encryption MANDATORY.
//   • state 'active' + KEK absent/invalid → ContentCryptoUnavailableError: NEVER write plaintext, NEVER read as if
//     all were well (worker/index.ts turns this into a stable 503).
//   • ANY state + this account ALREADY HAS a stored DEK (content_keys) + KEK absent now → same error: the account
//     already has encrypted content; pretending "no encryption" would corrupt or hide what already exists, whether
//     or not `active` is set globally.

import type { Env } from "../env";
import { timed } from "./serverTiming";
import {
  encryptField as encryptFieldRaw,
  decryptField as decryptFieldRaw,
  isEncryptedField,
  randomBytes,
  fromB64,
  toB64u,
  fromB64u,
} from "../../shared/fieldCrypto";

export type CryptoState = "off" | "active";

export { isEncryptedField };
// same signature as the e2e regime (plain, key, table, rowId, field): FIELD encryption is identical in both
// regimes, only the DEK comes from different places. Decryption adds to Server-Timing (#47).
export const encryptField = encryptFieldRaw;
export const decryptField: typeof decryptFieldRaw = (...args) => timed("decrypt", () => decryptFieldRaw(...args));

/**
 * Is encryption ON in this instance (KEK present)? Absence of CONTENT_KEK = local dev without the secret, OR a
 * deploy that lost the secret (see ContentCryptoUnavailableError above).
 */
export function contentCryptoEnabled(env: Env): boolean {
  return typeof env.CONTENT_KEK === "string" && env.CONTENT_KEK.length > 0;
}

/**
 * Signals "encryption is mandatory (or has already been used) here, but the key is not available NOW". The caller
 * must NEVER treat this as "fine, carry on in plaintext" or "return an empty field": that is exactly the hole this
 * type closes. worker/index.ts turns this into a stable 503 `{"error":"encrypted_content_unavailable"}`.
 */
export class ContentCryptoUnavailableError extends Error {
  constructor() {
    super("encrypted_content_unavailable");
    this.name = "ContentCryptoUnavailableError";
  }
}

// --- PERSISTENT STATE (migrations/0024_crypto_state.sql) ---
// Single-row singleton (id=1). Why in D1 and not just "does CONTENT_KEK exist?": see the comment at the top of the
// file. D1 records the INTENT separately from the PRESENCE of the key.
export async function getCryptoState(db: D1Database): Promise<CryptoState> {
  const row = await db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
  return row?.state === "active" ? "active" : "off";
}

/**
 * Turns on MANDATORY encryption. ONE WAY on purpose: there is no sibling function or route to "disable" it. Going
 * back to 'off' requires a manual UPDATE directly in D1 (a deliberate operator action), never a side effect of a
 * deploy or a request. Refuses to turn on without a configured KEK: activating without a key would brick the whole
 * account at once (every Class C read or write would immediately start returning 503). Idempotent: calling it again
 * when already 'active' is a no-op (`AND state = 'off'` simply finds no row to update).
 */
export async function activateCryptoState(db: D1Database, env: Env): Promise<CryptoState> {
  if (!contentCryptoEnabled(env)) throw new ContentCryptoUnavailableError();
  await db
    .prepare(
      "UPDATE app_crypto_state SET state = 'active', activated_at = datetime('now') WHERE id = 1 AND state = 'off'",
    )
    .run();
  return "active";
}

// --- KEK (root) ---
// Cached per isolate: importKey costs a WebCrypto round trip that need not repeat on every request. The KEK does
// not change at runtime (only via a new deploy + `wrangler secret put`).
let kekCache: { raw: string; key: Promise<CryptoKey> } | null = null;

function importKek(kekB64: string): Promise<CryptoKey> {
  if (kekCache && kekCache.raw === kekB64) return kekCache.key;
  const bytes = fromB64(kekB64);
  const key = crypto.subtle.importKey("raw", bytes as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  kekCache = { raw: kekB64, key };
  return key;
}

// --- Per-user DEK ('server' scope) ---
// Cached in memory per isolate: Map user_id → already unwrapped CryptoKey. Without it, every LIST read (GET
// /writing returns the whole tree) would do a SELECT + unwrap per row; here it is 1 SELECT (at worst, per request)
// and the rest are cache hits within the same isolate. It stores the PROMISE: a list decrypted with Promise.all in
// a cold isolate requested the same key once per row before the first response, and each request became a D1
// SELECT.
const dekCache = new Map<string, Promise<CryptoKey | null>>();

const DEK_PREFIX = "eutk1"; // own format (key), not to be confused with "eutc1"/"eutc2" (field)

async function wrapDek(dek: Uint8Array, kek: CryptoKey): Promise<string> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, kek, dek as BufferSource),
  );
  return `${DEK_PREFIX}.${toB64u(iv)}.${toB64u(ct)}`;
}

async function unwrapDek(wrapped: string, kek: CryptoKey): Promise<Uint8Array> {
  const parts = wrapped.split(".");
  if (parts.length !== 3 || parts[0] !== DEK_PREFIX) {
    throw new Error(`content_keys.wrapped_key em formato desconhecido (esperava ${DEK_PREFIX}.*)`);
  }
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64u(parts[1]!) as BufferSource },
    kek,
    fromB64u(parts[2]!) as BufferSource,
  );
  return new Uint8Array(pt);
}

const RESCUE_PREFIX = "eutr1"; // RESCUE envelope: RSA-OAEP brings its own randomness, carries no IV

/**
 * Fingerprint of the rescue public key: 16 hex chars of the SHA-256 of the SPKI. The same computation as
 * scripts/generate-rescue-key.mjs: if they ever diverge, the selftest below reports it.
 */
export async function rescueFingerprint(spkiB64: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", fromB64(spkiB64) as BufferSource);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

/**
 * Seals the SECOND envelope of the DEK, with the rescue public key (migrations/0045_kek_rescue.sql).
 *
 *  Returns null when no rescue key is configured: encryption keeps working the same, just without a safety net.
 *
 *  And it does NOT THROW, on purpose. This module's fail-closed is about READING CONTENT: there, degrading silently
 *  recreates the leak encryption exists to eliminate. This is different: taking down someone's sign-up because the
 *  RESCUE key is malformed would trade a safety net for an outage. The column stays NULL, the 0045 partial index
 *  sees it, and the backfill fills it later.
 *
 *  The risk is silence becoming a habit: a public key with a typo would make EVERY new account be born without
 *  rescue, shouting into a log nobody reads. So the real validation does not live here: it lives in the selftest
 *  (contentCryptoSelfTest), which checks the fingerprint and is a mandatory runbook step. Mechanism, not vigilance.
 */
async function wrapDekRescue(dek: Uint8Array, env: Env): Promise<{ wrapped: string; fp: string } | null> {
  const spki = env.CONTENT_KEK_RESCUE_PUB;
  const fp = env.CONTENT_KEK_RESCUE_FP;
  if (!spki || !fp) return null;
  try {
    const pub = await crypto.subtle.importKey(
      "spki",
      fromB64(spki) as BufferSource,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    );
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, dek as BufferSource));
    return { wrapped: `${RESCUE_PREFIX}.${toB64u(ct)}`, fp };
  } catch (error) {
    console.error("kek_rescue_wrap_failed", error);
    return null;
  }
}

/**
 * The user's DEK for the 'server' scope: looks it up in `content_keys`; if absent, generates 32 random bytes, wraps
 * them with the KEK and stores them. Idempotent through UNIQUE(user_id, scope): if two concurrent requests (same
 * isolate or not) get here together for the FIRST time, `ON CONFLICT ... DO NOTHING` makes whoever loses the INSERT
 * race simply re-read the winning row: never two DEKs for one account, never a constraint error blowing up the
 * request.
 *
 *  Returns `null` ONLY when it is safe to treat as "no encryption, usual behavior": state 'off' + KEK absent + this
 *  account NEVER had a stored DEK. In any other combination where the KEK is unavailable (state 'active', or an
 *  account that already has content_keys), it throws ContentCryptoUnavailableError: never pretend all is well. A
 *  KEK that is present but invalid (wrong format, wrong size, corrupted `wrapped_key`) also throws the same error,
 *  regardless of state: a key that does not open is never a "silent ok".
 */
export function getOrCreateDek(db: D1Database, env: Env, userId: string): Promise<CryptoKey | null> {
  const cached = dekCache.get(userId);
  if (cached) return cached;
  const loading = loadDek(db, env, userId);
  dekCache.set(userId, loading);
  // Only the opened key is kept: accounts without encryption and failures query the database again next time.
  loading.then(
    (dek) => {
      if (!dek) dekCache.delete(userId);
    },
    () => dekCache.delete(userId),
  );
  return loading;
}

async function loadDek(db: D1Database, env: Env, userId: string): Promise<CryptoKey | null> {
  if (!contentCryptoEnabled(env)) {
    const state = await getCryptoState(db);
    if (state === "active") throw new ContentCryptoUnavailableError();
    const existing = await db
      .prepare("SELECT 1 FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(userId)
      .first();
    // this account already had a stored DEK (encryption has run for it at some point): the KEK vanished later
    // (removed by mistake, incomplete rotation). Never go back to treating it as an "account without encryption".
    if (existing) throw new ContentCryptoUnavailableError();
    return null;
  }

  let kek: CryptoKey;
  try {
    kek = await importKek(env.CONTENT_KEK!);
  } catch {
    throw new ContentCryptoUnavailableError(); // KEK present but malformed (base64/size)
  }

  const existingRow = await db
    .prepare("SELECT wrapped_key FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
    .bind(userId)
    .first<{ wrapped_key: string }>();

  let wrapped: string;
  if (existingRow) {
    wrapped = existingRow.wrapped_key;
  } else {
    // the raw bytes stay in a variable only while BOTH envelopes are sealed: the operational one (AES-GCM with the
    // KEK) and the rescue one (RSA-OAEP with the public key). After this nobody holds the plaintext DEK outside
    // what WebCrypto itself keeps.
    const raw = randomBytes(32);
    const fresh = await wrapDek(raw, kek);
    const resgate = await wrapDekRescue(raw, env);
    await db
      .prepare(
        `INSERT INTO content_keys (id, user_id, scope, wrapped_key, wrapped_key_rescue, rescue_fp)
         VALUES (?1, ?2, 'server', ?3, ?4, ?5)
         ON CONFLICT (user_id, scope) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), userId, fresh, resgate?.wrapped ?? null, resgate?.fp ?? null)
      .run();
    // re-read: if another request won the race between the SELECT above and this INSERT, the stored row is THEIRS:
    // discard the `fresh` one I generated and use what is actually in the database.
    const after = await db
      .prepare("SELECT wrapped_key FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(userId)
      .first<{ wrapped_key: string }>();
    wrapped = after!.wrapped_key;
  }

  let dekBytes: Uint8Array;
  try {
    dekBytes = await unwrapDek(wrapped, kek);
  } catch {
    // KEK present but WRONG for this row (incomplete rotation) or corrupted wrapped_key: the row stays intact in
    // the database (it does not vanish or get silently replaced), it just does not decrypt WHILE this lasts.
    throw new ContentCryptoUnavailableError();
  }
  return crypto.subtle.importKey("raw", dekBytes as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// --- SELF-TEST (step 11 of the runbook, docs/ENCRYPTION.md) ---
// Proves that the live CONTENT_KEK is intact and that the field format (AAD v2) works, WITHOUT touching any user
// account: generates an EPHEMERAL DEK (never written to `content_keys`, never cached in `dekCache`) and does the
// whole round trip with it alone. Called by worker/routes/adminCrypto.ts POST /selftest, between steps 10 (KEK
// live) and 12 ('active' state, the point of no return) of the cutover sequence.
export interface CryptoSelfTestResult {
  ok: boolean;
  state: CryptoState;
  content_kek_present: boolean;
  kek_fingerprint: string | null;
  checks: {
    kek_valid: boolean;
    dek_roundtrip: boolean;
    field_roundtrip: boolean;
    aad_isolation: boolean;
    // Rescue (migrations/0045_kek_rescue.sql). `null` = no rescue key configured: legitimate in dev, and the app
    // works the same; in production it means the safety net does not exist. `false` = it exists and is WRONG, which
    // is worse than not having one: every new account would be born without rescue, shouting into a log nobody
    // reads.
    rescue_ok: boolean | null;
  };
  rescue_fingerprint: string | null;
  error?: string;
}

/**
 * KEK fingerprint for human checking (runbook step 4: "is the recovery copy kept outside Cloudflare the SAME as the
 * live one?"). First 8 bytes of the SHA-256 of the raw key, in hex: NEVER the key itself, nor enough material to
 * reconstruct it.
 */
async function kekFingerprint(kekB64: string): Promise<string> {
  const bytes = fromB64(kekB64);
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function runCryptoSelfTest(db: D1Database, env: Env): Promise<CryptoSelfTestResult> {
  const state = await getCryptoState(db);
  const checks = {
    kek_valid: false,
    dek_roundtrip: false,
    field_roundtrip: false,
    aad_isolation: false,
    rescue_ok: null as boolean | null,
  };

  if (!contentCryptoEnabled(env)) {
    return {
      ok: false,
      state,
      content_kek_present: false,
      kek_fingerprint: null,
      checks,
      rescue_fingerprint: null,
      error: "content_kek_missing",
    };
  }

  // 1) the KEK is present and valid (correct size/base64). Requires EXACTLY 32 bytes: being "a size AES-GCM
  //    accepts" is not enough (128/192/256 bits would all import without error): docs/ENCRYPTION.md asks for 32
  //    bytes from a CSPRNG, and a KEK of another size due to a generation mistake (e.g. copied hex instead of
  //    base64, or truncated) must fail here, not in production.
  let kek: CryptoKey;
  try {
    const bytes = fromB64(env.CONTENT_KEK!);
    if (bytes.length !== 32) throw new Error("kek_wrong_length");
    kek = await importKek(env.CONTENT_KEK!);
    checks.kek_valid = true;
  } catch {
    return {
      ok: false,
      state,
      content_kek_present: true,
      kek_fingerprint: null,
      checks,
      rescue_fingerprint: null,
      error: "content_kek_invalid",
    };
  }

  const kek_fingerprint = await kekFingerprint(env.CONTENT_KEK!);

  // 1b) the RESCUE key (migrations/0045_kek_rescue.sql). A round trip cannot be proven here: the private key is in
  // a vault, which is exactly why it protects. What can be proven is that the public key IMPORTS, that it SEALS an
  // envelope, and that the fingerprint declared in env is its own. The third is what catches the real mistake: a
  // public key swapped by accident would keep encrypting beautifully, and the rescue would fail only on the day it
  // was used, too late.
  let rescue_fingerprint: string | null = null;
  if (env.CONTENT_KEK_RESCUE_PUB || env.CONTENT_KEK_RESCUE_FP) {
    try {
      if (!env.CONTENT_KEK_RESCUE_PUB || !env.CONTENT_KEK_RESCUE_FP) throw new Error("rescue_half_configured");
      const real = await rescueFingerprint(env.CONTENT_KEK_RESCUE_PUB);
      if (real !== env.CONTENT_KEK_RESCUE_FP) throw new Error("rescue_fingerprint_mismatch");
      const provaResgate = await wrapDekRescue(randomBytes(32), env);
      if (!provaResgate) throw new Error("rescue_wrap_failed");
      rescue_fingerprint = real;
      checks.rescue_ok = true;
    } catch (e) {
      checks.rescue_ok = false;
      return {
        ok: false,
        state,
        content_kek_present: true,
        kek_fingerprint,
        checks,
        rescue_fingerprint,
        error: e instanceof Error ? e.message : "rescue_invalid",
      };
    }
  }

  try {
    // 2) wraps/unwraps a DISPOSABLE DEK: it never leaves this function, never goes to D1.
    const original = randomBytes(32);
    const wrapped = await wrapDek(original, kek);
    const unwrapped = await unwrapDek(wrapped, kek);
    checks.dek_roundtrip = original.length === unwrapped.length && original.every((b, i) => b === unwrapped[i]);
    if (!checks.dek_roundtrip) throw new Error("dek_roundtrip_failed");

    const dek = await crypto.subtle.importKey("raw", original as BufferSource, { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt",
    ]);

    // 3) encrypts/decrypts a test text: unicode + long text, EXACT round trip.
    const longText = `autoteste da cifra — café ☕, 中文, emoji 🔒 — ${"lorem ipsum dolor sit amet ".repeat(80)}`;
    const ciphertext = await encryptFieldRaw(longText, dek, "__selftest__", "linha-a", "campo");
    const decrypted = await decryptFieldRaw(ciphertext, dek, "__selftest__", "linha-a", "campo");
    checks.field_roundtrip = decrypted === longText;
    if (!checks.field_roundtrip) throw new Error("field_roundtrip_failed");

    // 4) AAD isolation (guarantee of the v2 format, shared/fieldCrypto.ts): the SAME ciphertext cannot decrypt
    //    while claiming another row: transplanting ciphertext between rows/tables must fail in GCM. If this passes
    //    here, the live format is correct.
    let leaked = false;
    try {
      await decryptFieldRaw(ciphertext, dek, "__selftest__", "linha-b", "campo");
      leaked = true; // should not have decrypted: the AAD would not be isolating any row
    } catch {
      // esperado: GCM rejeita a AAD errada
    }
    checks.aad_isolation = !leaked;
    if (leaked) throw new Error("aad_isolation_failed");
  } catch (e) {
    return {
      ok: false,
      state,
      content_kek_present: true,
      kek_fingerprint,
      checks,
      rescue_fingerprint,
      error: e instanceof Error ? e.message : "selftest_failed",
    };
  }

  return { ok: true, state, content_kek_present: true, kek_fingerprint, checks, rescue_fingerprint };
}

// --- RESCUE BACKFILL (migrations/0045_kek_rescue.sql) ---
// A new account is born with both envelopes. Those that existed before 0045 have `wrapped_key_rescue` NULL, and
// this is what closes the gap.
//
// It also serves to ROTATE the rescue key: the selection picks both those with no wrapping and those with one
// sealed by an OLD public key (rescue_fp different from env). Rotating the key becomes running this again: no
// migration, no special step.
//
// In batches on purpose: a few accounts fit in one call, 100 thousand do not. The caller repeats until `remaining`
// reaches zero, and the 0045 partial index makes the selection cost almost nothing.

export interface RescueBackfillResult {
  ok: boolean;
  fingerprint: string | null;
  /** wrapped in this call */
  processed: number;
  /** still without a wrapping (or with one from an old key) AFTER this call */
  remaining: number;
  /**
   * rows whose `wrapped_key` did not open with the current KEK: they are not errors of this backfill, they are an
   * earlier problem (incomplete rotation, corrupted row) that it does NOT try to hide.
   */
  unreadable: number;
  error?: string;
}

export async function backfillRescueWraps(db: D1Database, env: Env, limit = 200): Promise<RescueBackfillResult> {
  const vazio = { fingerprint: null, processed: 0, remaining: 0, unreadable: 0 };
  if (!contentCryptoEnabled(env)) return { ok: false, ...vazio, error: "content_kek_missing" };
  if (!env.CONTENT_KEK_RESCUE_PUB || !env.CONTENT_KEK_RESCUE_FP) {
    return { ok: false, ...vazio, error: "rescue_key_missing" };
  }
  // same guard as the selftest: never wrap 110 DEKs with a public key that is not the one the vault keeps. A
  // backfill with the wrong key is worse than no backfill: it looks done.
  const fingerprint = await rescueFingerprint(env.CONTENT_KEK_RESCUE_PUB);
  if (fingerprint !== env.CONTENT_KEK_RESCUE_FP) {
    return { ok: false, ...vazio, fingerprint, error: "rescue_fingerprint_mismatch" };
  }

  let kek: CryptoKey;
  try {
    kek = await importKek(env.CONTENT_KEK!);
  } catch {
    return { ok: false, ...vazio, fingerprint, error: "content_kek_invalid" };
  }

  const pendentes = `wrapped_key_rescue IS NULL OR rescue_fp IS NOT ?1`;
  const lote = (
    await db
      .prepare(`SELECT id, wrapped_key FROM content_keys WHERE ${pendentes} LIMIT ?2`)
      .bind(fingerprint, limit)
      .all<{ id: string; wrapped_key: string }>()
  ).results;

  let processed = 0;
  let unreadable = 0;
  for (const linha of lote) {
    let raw: Uint8Array;
    try {
      raw = await unwrapDek(linha.wrapped_key, kek);
    } catch {
      // the current KEK does not open this row. Leave it as is and COUNT it: making it disappear in a silent catch
      // would be the same sin this project has been fixing.
      console.error("kek_rescue_backfill_unreadable", linha.id);
      unreadable++;
      continue;
    }
    const resgate = await wrapDekRescue(raw, env);
    if (!resgate) {
      unreadable++;
      continue;
    }
    await db
      .prepare("UPDATE content_keys SET wrapped_key_rescue = ?1, rescue_fp = ?2 WHERE id = ?3")
      .bind(resgate.wrapped, resgate.fp, linha.id)
      .run();
    processed++;
  }

  const restantes = await db
    .prepare(`SELECT COUNT(*) AS n FROM content_keys WHERE ${pendentes}`)
    .bind(fingerprint)
    .first<{ n: number }>();

  return { ok: true, fingerprint, processed, remaining: restantes?.n ?? 0, unreadable };
}

/**
 * FOR TESTS ONLY: resets the per-isolate caches (imported KEK + unwrapped DEKs): simulates a "new isolate / new
 * deploy" (the real scenario in docs/ENCRYPTION.md: the KEK disappears from one deploy to the next) without having
 * to tear down the whole Miniflare. Never called in production code; no route imports it.
 */
export function __resetCryptoCachesForTests(): void {
  dekCache.clear();
  kekCache = null;
}

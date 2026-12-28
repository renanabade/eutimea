// tests/helpers/worker.ts: ROUTE harness for the contract tests (§9).
//
// Starts a real, ephemeral D1 (Miniflare/workerd, in memory) per test file, applies the repo's migrations (the SAME
// chain wrangler runs) and serves the Hono Worker via app.fetch. Each test speaks real HTTP, session cookie
// included, so what is asserted is the real behavior of the routes (auth middleware + sourceAccess + queries), not
// a mock.

import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import path from "node:path";
import { randomUUID, webcrypto } from "node:crypto";
import app from "../../worker/index";
import { hashToken } from "../../worker/auth/session";
import { D1SobreSqlite } from "./d1sqlite";

// The worker uses `crypto.randomUUID()` as a global (it exists in workerd in production). In vitest's Node the bare
// `crypto` may not be exposed; we guarantee it here, without touching the worker code.
if (!(globalThis as { crypto?: unknown }).crypto) {
  (globalThis as { crypto?: unknown }).crypto = webcrypto;
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function loadStatements(file: string): string[] {
  return parseMigrationSql(readFileSync(file, "utf8"));
}

/** Separates SQL outside quotes/comments, preserving the internal statements of CREATE TRIGGER. */
export function parseMigrationSql(raw: string): string[] {
  const statements: string[] = [];
  let out = "";
  let quote = "";
  let prefix: string[] = [];
  let trigger = false;
  let triggerBody = false;
  let bodyStatementStart = false;
  const finish = () => {
    if (out.trim()) statements.push(out.trim());
    out = "";
    prefix = [];
    trigger = triggerBody = bodyStatementStart = false;
  };

  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    const n = raw[i + 1];
    if (quote) {
      out += c;
      if (c === quote) {
        if (n === quote && quote !== "]") {
          out += n;
          i++;
        } else quote = "";
      }
      continue;
    }
    if (c === "-" && n === "-") {
      while (i < raw.length && raw[i] !== "\n" && raw[i] !== "\r") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && n === "*") {
      const end = raw.indexOf("*/", i + 2);
      i = end < 0 ? raw.length : end + 1;
      out += " "; // CREATE and TABLE split by an empty block comment are still two tokens.
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      quote = c === "[" ? "]" : c;
      bodyStatementStart = false;
      out += c;
      continue;
    }
    if (/[a-z_]/i.test(c)) {
      const start = i;
      while (i + 1 < raw.length && /[a-z0-9_$]/i.test(raw[i + 1]!)) i++;
      const token = raw.slice(start, i + 1);
      const word = token.toUpperCase();
      if (prefix.length < 3) {
        prefix.push(word);
        trigger =
          prefix[0] === "CREATE" &&
          (prefix[1] === "TRIGGER" || ((prefix[1] === "TEMP" || prefix[1] === "TEMPORARY") && prefix[2] === "TRIGGER"));
      }
      if (triggerBody) {
        // CASE...END (nested too) stays inside one statement. Only an END after BEGIN or after an internal `;`
        // closes the trigger; `SET end = ...` is also safe.
        if (bodyStatementStart && word === "END") triggerBody = false;
        bodyStatementStart = false;
      } else if (trigger && word === "BEGIN") {
        triggerBody = bodyStatementStart = true;
      }
      out += token;
      continue;
    }
    if (c === ";") {
      if (triggerBody) {
        out += c;
        bodyStatementStart = true;
      } else finish();
      continue;
    }
    if (!/\s/.test(c)) bodyStatementStart = false;
    out += c;
  }
  finish();
  return statements;
}

/**
 * Flattens a statement to ONE line, respecting literals.
 *
 *  D1's `exec()` wants one statement per line, and that is why it is ~20x faster than `batch()` here: the cost of
 *  batch is one API round trip per statement, not SQL execution. But flattening with a naive `replace(/\s+/g, " ")`
 *  ERASES line breaks inside strings. Measured: Scott's demo note lost the body paragraphs, and the database ended
 *  up different without anyone noticing. So the flattening walks the text and only changes what is outside
 *  quotes/brackets.
 *
 *  Returns `null` when the literal contains a real line break: then it cannot be put on a single line without
 *  changing the data, and that statement goes back to the slow path.
 */
export function flattenStatement(sql: string): string | null {
  let out = "";
  let quote = "";
  let espaco = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (quote) {
      if (c === "\n" || c === "\r") return null; // multiline literal: do not flatten
      out += c;
      if (c === quote) {
        const n = sql[i + 1];
        if (n === quote && quote !== "]") {
          out += n;
          i++;
        } else quote = "";
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      quote = c === "[" ? "]" : c;
      out += c;
      espaco = false;
      continue;
    }
    if (/\s/.test(c)) {
      if (!espaco && out) {
        out += " ";
        espaco = true;
      }
      continue;
    }
    espaco = false;
    out += c;
  }
  return out.trim() || null;
}

/** The repo's migrations in the requested range, in the order wrangler runs them. */
function migrationFiles({ after = -Infinity, through = Infinity }: MigrationRange = {}) {
  const migDir = path.join(ROOT, "migrations");
  return readdirSync(migDir)
    .flatMap((file) => {
      const prefix = /^(\d+).*\.sql$/.exec(file);
      return prefix ? [{ file: path.join(migDir, file), version: Number(prefix[1]) }] : [];
    })
    .filter(({ version }) => version > after && version <= through)
    .sort((a, b) => a.version - b.version || a.file.localeCompare(b.file));
}

export interface MigrationRange {
  after?: number;
  through?: number;
}

/**
 * The real chain: one `batch()` per FILE, exactly as wrangler applies it. It is the reference of truth: slow, and
 * used as such in `tests/migrationsHarness.test.ts`.
 */
export async function applyMigrationsChain(
  db: Pick<D1Database, "prepare" | "batch">,
  range: MigrationRange = {},
): Promise<void> {
  for (const { file } of migrationFiles(range)) {
    const statements = loadStatements(file);
    if (statements.length) await db.batch(statements.map((sql) => db.prepare(sql)));
  }
}

/**
 * Applies a range: `after` is exclusive and `through` inclusive; without bounds it applies all.
 *
 *  Fast path, because this runs in 94 test files and was the most expensive item in the repo: the real chain cost
 *  ~5.1s per harness against ~0.25s here. The cost was NOT executing the SQL: it was one round trip per statement
 *  through the `batch()` API; `exec()` sends the whole file at once, requiring one statement per line in return.
 *
 *  TWO things must survive the shortcut, and both broke before they got it right:
 *
 *  1. THE CONTENT. Flattening with `replace(/\s+/g," ")` erases line breaks inside strings: Scott's demo note lost
 *     its paragraphs. That is why `flattenStatement` respects literals and returns `null` when it cannot flatten;
 *     that statement goes back through `batch()`, in its place in the queue.
 *
 *  2. PER-FILE ATOMICITY. D1's `batch()` rolls back the whole batch when a statement fails, and
 *     `tests/financeSyncMigration.test.ts` depends on that: it requires that a half-applied 0054 leaves no DDL,
 *     clock or bootstrap behind. A bare `exec()` commits statement by statement and silently broke that contract.
 *     So the shortcut is only used when the database offers `execAtomic` (the test adapter), and grouping is PER
 *     FILE, which is the same atomicity boundary the real chain has. Without `execAtomic` (real D1, which does not
 *     accept explicit transactions) it falls back to the chain.
 */
export async function applyMigrations(
  db: Pick<D1Database, "prepare" | "batch">,
  range: MigrationRange = {},
): Promise<void> {
  const atomico = (db as Partial<{ execAtomic: (sql: string) => Promise<void> }>).execAtomic;
  if (typeof atomico !== "function") return applyMigrationsChain(db, range);

  for (const { file } of migrationFiles(range)) {
    const statements = loadStatements(file);
    if (!statements.length) continue;
    const achatados = statements.map(flattenStatement);
    if (achatados.every((s): s is string => s !== null)) {
      await atomico.call(db, achatados.join(";\n") + ";");
    } else {
      // file with a multiline literal: goes entirely through batch, which is also atomic
      await db.batch(statements.map((sql) => db.prepare(sql)));
    }
  }
}

export interface ApiResult<T = any> {
  status: number;
  json: T;
  headers: Headers;
}

export interface TestUser {
  id: string;
  token: string;
}

export interface Harness {
  db: D1Database;
  dispose(): Promise<void>;
  /**
   * Calls an API route with (or without) a session. `token=null` = anonymous. The path starts with "/api". Extra
   * `headers` (e.g. admin secrets) are optional; most calls do not need them.
   */
  request<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>>;
  /** Variant for integrations that validate raw bytes (for example, a webhook signature). */
  requestRaw<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body: string,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>>;
  requestForm<T = any>(token: string | null, apiPath: string, form: FormData): Promise<ApiResult<T>>;
  /**
   * Like `request`, but with a DIFFERENT ENV (merged over the harness base env). It simulates a deploy where a
   * secret changed or disappeared (e.g. CONTENT_KEK removed) WITHOUT needing to start another Miniflare/D1: the
   * database is still the SAME `db`, only what the Worker "sees" in `env` on this call differs. Used by the tests
   * for docs/ENCRYPTION.md, item A (the KEK disappears after having already encrypted, a scenario that only makes
   * sense against the SAME data).
   */
  requestWithEnv<T = any>(
    envOverrides: Record<string, unknown>,
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>>;
  /**
   * Creates a user + live session and returns { id, token }. Born with the email CONFIRMED, which is the state of a
   * normal account after sign-up, so tests of other features need not know the verification gate exists. Whoever
   * tests the gate itself asks for `{ emailVerified: false }` on purpose (tests/emailVerified.test.ts).
   */
  createUser(name?: string, opts?: { emailVerified?: boolean; timeZone?: string | null }): Promise<TestUser>;
  /**
   * Marks as confirmed the email of someone who just went through `POST /api/auth/register`. Since 2026-09-03
   * password sign-up does NOT open a session: it returns `verification_required` and emails a six-digit code; `POST
   * /api/auth/login` answers 403 until the code is consumed. Whoever tests that gate walks the whole path with the
   * real code (tests/emailVerified.test.ts). For other tests, confirmation is a PRECONDITION, not the subject.
   * This shortcut puts the account in the same state a real person reaches login in, for the same reason
   * `createUser` is born confirmed.
   */
  confirmSignup(email: string): Promise<void>;
}

/**
 * `envOverrides` turns on optional settings from worker/env.ts that have no value in dev/test by default (e.g.
 * CONTENT_KEK, docs/ENCRYPTION.md). Without this, every test would run only the degraded path (encryption off),
 * which is only HALF of the contract this harness must prove.
 */
export async function makeHarness(
  envOverrides: Record<string, unknown> = {},
  options: { migrationThrough?: number } = {},
): Promise<Harness> {
  // Miniflare's D1 lives in a separate process (workerd) and each query pays the round trip: ~56ms measured,
  // against ~0.002ms in in-process SQLite. Since `GET /auth/me` makes ~6 queries, it was the transport, not the
  // SQL, that made the suite drag. The adapter covers the surface the worker uses and `tests/d1Conformance.test.ts`
  // proves it answers like real D1. `EUT_TEST_D1=miniflare` brings back the real D1 (`npm run test:d1`; CI runs the
  // suite this way every week).
  const usarMiniflare = process.env.EUT_TEST_D1 === "miniflare";
  const mf = usarMiniflare
    ? new Miniflare(
        convertV4MiniflareOptions({
          workers: [
            {
              modules: true,
              script: "export default { fetch() { return new Response('x'); } };",
              d1Databases: { DB: ":memory:" },
            },
          ],
        }),
      )
    : null;
  const db = (mf ? await mf.getD1Database("DB") : new D1SobreSqlite()) as unknown as D1Database;

  await applyMigrations(db, { through: options.migrationThrough });

  const env = {
    DB: db,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    SESSION_SECRET: "test-secret",
    APP_ENV: "test",
    MOD_EMAIL: "dono@interno.test",
    ...envOverrides,
  } as unknown as Parameters<typeof app.fetch>[1];
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

  async function requestAgainst<T = any>(
    envForCall: unknown,
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { "content-type": "application/json", ...extraHeaders };
    if (token) headers["cookie"] = `eut_session=${token}`;
    const req = new Request("http://test" + apiPath, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const res = await app.fetch(req, envForCall as Parameters<typeof app.fetch>[1], ctx);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json: json as T, headers: res.headers };
  }

  async function request<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    return requestAgainst<T>(env, token, method, apiPath, body, headers);
  }

  async function requestRaw<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body: string,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    const requestHeaders: Record<string, string> = { "content-type": "application/json", ...headers };
    if (token) requestHeaders.cookie = `eut_session=${token}`;
    const req = new Request("http://test" + apiPath, { method, headers: requestHeaders, body });
    const res = await app.fetch(req, env as Parameters<typeof app.fetch>[1], ctx);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json: json as T, headers: res.headers };
  }

  async function requestForm<T = any>(token: string | null, apiPath: string, form: FormData): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { origin: "http://test" };
    if (token) headers.cookie = `eut_session=${token}`;
    const res = await app.fetch(
      new Request("http://test" + apiPath, { method: "POST", headers, body: form }),
      env,
      ctx,
    );
    const body = await res.text();
    let json: unknown = null;
    try {
      json = body ? JSON.parse(body) : null;
    } catch {
      json = body;
    }
    return { status: res.status, json: json as T, headers: res.headers };
  }

  async function requestWithEnv<T = any>(
    envOverrides: Record<string, unknown>,
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    return requestAgainst<T>({ ...env, ...envOverrides }, token, method, apiPath, body, headers);
  }

  let seq = 0;
  async function createUser(
    name?: string,
    opts?: { emailVerified?: boolean; timeZone?: string | null },
  ): Promise<TestUser> {
    seq++;
    const id = `u${seq}-${randomUUID().slice(0, 8)}`;
    const token = `sess-${randomUUID().replace(/-/g, "")}`;
    // The time zone is filled in by default because in PRODUCTION it always is: sign-up sends the browser's time
    // zone (LoginPage.tsx → worker/routes/auth.ts). A fixture without a time zone created an account that does not
    // exist out there and hid the paths that depend on it. Whoever wants to test the legacy account without a time
    // zone asks explicitly for `{ timeZone: null }`.
    await db
      .prepare(
        `INSERT INTO users (id, display_name, time_zone, email_verified_at)
         VALUES (?1, ?2, ?3, ${opts?.emailVerified === false ? "NULL" : "datetime('now')"})`,
      )
      .bind(id, name ?? `User ${seq}`, opts?.timeZone === undefined ? "America/Sao_Paulo" : opts.timeZone)
      .run();
    const expires = new Date(Date.now() + 86_400_000).toISOString();
    // D1 stores the HASH of the token (worker/auth/session.ts); the cookie carries the raw token. The helper
    // mirrors this, otherwise resolveUserId hashes it and does not find the session (401).
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
      .bind(await hashToken(token), id, expires)
      .run();
    return { id, token };
  }

  async function confirmSignup(email: string): Promise<void> {
    const norm = email.trim().toLowerCase();
    const res = await db
      .prepare(
        `UPDATE users SET email_verified_at = datetime('now')
          WHERE id = (SELECT user_id FROM auth_identities
                       WHERE provider = 'password' AND provider_uid = ?1)`,
      )
      .bind(norm)
      .run();
    // Fail LOUDLY: a wrong email here would leave the next test getting 403 and looking like a product bug.
    if (res.meta.changes !== 1) throw new Error(`confirmSignup: nenhuma conta com o e-mail ${norm}`);
  }

  // Closes the handle that is OURS. Miniflare's `db` is a stub for the workerd process: after `mf.dispose()` it is
  // POISONED and touching any of its properties, including asking whether a `close` exists, throws "Attempted to
  // use poisoned stub". The first version of this did exactly that and brought down 99 test files on real D1, with
  // the tests passing and the teardown failing. That is why the reference to the adapter is saved BEFORE, and only
  // it is closed.
  const adaptadorLocal = mf ? null : (db as unknown as { close(): void });
  // Idempotent: some files close in `afterEach` AND in `afterAll`, and the already destroyed Miniflare stub throws
  // when touched again.
  let jaFechado = false;
  const dispose = async () => {
    if (jaFechado) return;
    jaFechado = true;
    adaptadorLocal?.close();
    await mf?.dispose();
  };
  return { db, dispose, request, requestRaw, requestForm, requestWithEnv, createUser, confirmSignup };
}

/** Inspect persisted signup state without exposing pending identities through the public API. */
export async function registeredUser(h: Pick<Harness, "db">, email: string) {
  const user = await h.db
    .prepare(
      "SELECT u.*, a.email FROM users u JOIN auth_identities a ON a.user_id=u.id WHERE a.provider='password' AND a.provider_uid=?1",
    )
    .bind(email.trim().toLowerCase())
    .first<{ id: string; email: string; theme: string; created_at: string }>();
  if (!user) throw new Error("synthetic signup missing");
  return user;
}

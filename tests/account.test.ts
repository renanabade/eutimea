// tests/account.test.ts: account management CONTRACT (Block C14): password change and account deletion.
//
// Speaks real HTTP to the Worker over an ephemeral D1 (tests/helpers/worker.ts): register/login, real PBKDF2 and
// the DELETE cascade scoped by user_id (CONTRACTS §9). What is proven:
//   1. Changing the password while logged in checks the current one and the new one works at login (the old one
//      stops).
//   2. Deleting the account EMPTIES all of the user's tables, and touches nobody else's account (nor deletes an
//      item another owner has, even if this user created it: created_by → NULL).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { registeredUser, makeHarness, type Harness } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

/**
 * Registers through the real route (creates users + auth_identities + categories) and returns a live session. The
 * register cookie does not come back through the harness, so a separate session is written (multi-session is fine).
 */
async function registerAndSession(email: string, password: string, name: string) {
  const res = await h.request(null, "POST", "/api/auth/register", {
    email,
    password,
    display_name: name,
    locale: "pt",
  });
  expect(res.status).toBe(201);
  // signup is born pending (email code); the gate has its own sentinel in tests/emailVerified.test.ts, here it is
  // only the step until the account can sign in.
  await h.confirmSignup(email);
  const userId = (await registeredUser(h, email)).id;
  const token = `sess-${randomUUID().replace(/-/g, "")}`;
  await h.db
    .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
    .bind(await hashToken(token), userId, new Date(Date.now() + 86_400_000).toISOString())
    .run();
  return { userId, token };
}

async function count(table: string, userId: string): Promise<number> {
  const col = table === "users" ? "id" : "user_id";
  const r = await h.db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?1`)
    .bind(userId)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

// Seeds ONE row in each user_id-scoped table the DELETE must sweep.
async function seedAll(userId: string, sourceId: string) {
  const uuid = () => randomUUID();
  await h.db.batch([
    // categories used to come free with the signup's default folders; those were removed on 2026-09-02
    // (tests/seed.test.ts), and the table must stay covered by the DELETE sweep.
    h.db.prepare("INSERT INTO categories (id, user_id, name, position) VALUES (?1,?2,'Pasta',0)").bind(uuid(), userId),
    h.db
      .prepare(
        "INSERT INTO finance_subscriptions (id, user_id, name, amount_cents, currency, period) VALUES (?1,?2,'Assinatura',1990,'BRL','monthly')",
      )
      .bind(uuid(), userId),
    h.db
      .prepare("INSERT INTO source_items (id, source_id, user_id, title) VALUES (?1,?2,?3,?4)")
      .bind(uuid(), sourceId, userId, "item"),
    h.db
      .prepare("INSERT INTO completion_log (source_key, user_id, source_id, done) VALUES (?1,?2,?3,1)")
      .bind(`${sourceId}|2026-07-07|x-${userId}`, userId, sourceId),
    h.db
      .prepare("INSERT INTO item_flags (id, user_id, source_key, flag) VALUES (?1,?2,?3,'highlight')")
      .bind(uuid(), userId, `${sourceId}|k`),
    h.db
      .prepare("INSERT INTO note_pages (id, user_id, kind, title, body) VALUES (?1,?2,'page','n','b')")
      .bind(uuid(), userId),
    h.db
      .prepare("INSERT INTO agenda_events (id, user_id, source_id, title, date) VALUES (?1,?2,?3,'e','2026-07-07')")
      .bind(uuid(), userId, sourceId),
    h.db
      .prepare(
        "INSERT INTO agenda_exceptions (id, user_id, series_id, original_date, action) VALUES (?1,?2,?3,'2026-07-07','cancel')",
      )
      .bind(uuid(), userId, uuid()),
    h.db.prepare("INSERT INTO suggestions (id, user_id, text) VALUES (?1,?2,'oi')").bind(uuid(), userId),
    h.db
      .prepare("INSERT INTO entitlements (id, user_id, key) VALUES (?1,?2,?3)")
      .bind(uuid(), userId, `theme:${userId}`),
    h.db
      .prepare(
        "INSERT INTO apple_tokens (user_id, client_id, sub, envelope) VALUES (?1,'com.eutimea.app','apple-sub','v1.x')",
      )
      .bind(userId),
    h.db.prepare("INSERT INTO sync_meta (user_id, key, value) VALUES (?1,'k','v')").bind(userId),
  ]);
}

const SCOPED_TABLES = [
  "users",
  "categories",
  "sources",
  "source_items",
  "completion_log",
  "item_flags",
  "note_pages",
  "agenda_events",
  "agenda_exceptions",
  "suggestions",
  "entitlements",
  "sync_meta",
  "auth_identities",
  "sessions",
  "finance_subscriptions",
  "apple_tokens",
];

describe("CONTRACT · password change while logged in", () => {
  it("checks the current password, accepts the new one, and the new one works (the old one no longer signs in)", async () => {
    const { token, userId } = await registerAndSession("ana@ex.com", "corrente-azul-9", "Ana");
    // This contract tests passwords; current login requires an already verified account.
    await h.db.prepare("UPDATE users SET email_verified_at=datetime('now') WHERE id=?1").bind(userId).run();

    const wrong = await h.request(token, "POST", "/api/auth/password", {
      current_password: "nao-e-essa-1",
      new_password: "verde-monte-7",
    });
    expect(wrong.status).toBe(401);
    expect(wrong.json.error).toBe("wrong_password");

    const ok = await h.request(token, "POST", "/api/auth/password", {
      current_password: "corrente-azul-9",
      new_password: "verde-monte-7",
    });
    expect(ok.status).toBe(200);

    const oldLogin = await h.request(null, "POST", "/api/auth/login", {
      email: "ana@ex.com",
      password: "corrente-azul-9",
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await h.request(null, "POST", "/api/auth/login", {
      email: "ana@ex.com",
      password: "verde-monte-7",
    });
    expect(newLogin.status).toBe(200);
  });
});

describe("CONTRACT · account deletion is scoped by user_id (§9)", () => {
  it("empties ALL of the user's tables and touches nobody else's account", async () => {
    const a = await registerAndSession("dono@ex.com", "corrente-azul-9", "Dono");
    const b = await registerAndSession("outro@ex.com", "corrente-azul-9", "Outro");

    // each one creates a 'list' source through the real route
    const srcA = (await h.request(a.token, "POST", "/api/sources", { type: "list", title: "A" })).json.source
      .id as string;
    const srcB = (await h.request(b.token, "POST", "/api/sources", { type: "list", title: "B" })).json.source
      .id as string;

    await seedAll(a.userId, srcA);
    await seedAll(b.userId, srcB);

    // A is a member of B's source and created an item there (A's authorship in ANOTHER owner's source).
    await h.db
      .prepare("INSERT INTO source_members (source_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(srcB, a.userId)
      .run();
    const itemAonB = randomUUID();
    await h.db
      .prepare("INSERT INTO source_items (id, source_id, user_id, title, created_by) VALUES (?1,?2,?3,'de A',?4)")
      .bind(itemAonB, srcB, b.userId, a.userId)
      .run();
    // B is a member of A's source (membership must disappear along with A's source).
    await h.db
      .prepare("INSERT INTO source_members (source_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(srcA, b.userId)
      .run();

    // sanity: before deleting, A has rows in every scoped table.
    for (const tbl of SCOPED_TABLES) expect(await count(tbl, a.userId)).toBeGreaterThan(0);
    // Leftovers without an FK to users: the sync version log (owner_id) and the Assistant budget, which stores the
    // account inside the resource name.
    const versionTables = (
      await h.db
        .prepare(
          "SELECT m.name FROM sqlite_master m WHERE m.type='table' AND m.name LIKE '%\\_sync\\_versions' ESCAPE '\\' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'owner_id')",
        )
        .all<{ name: string }>()
    ).results.map((row) => row.name);
    expect(versionTables.length).toBeGreaterThan(10);
    const leftovers = async () => {
      let n = 0;
      for (const table of versionTables)
        n += (await h.db
          .prepare(`SELECT COUNT(*) n FROM ${table} WHERE owner_id = ?1`)
          .bind(a.userId)
          .first<{ n: number }>())!.n;
      n += (await h.db
        .prepare("SELECT COUNT(*) n FROM assistant_budget WHERE resource = ?1")
        .bind(`user_neurons:${a.userId}`)
        .first<{ n: number }>())!.n;
      n += (await h.db
        .prepare("SELECT COUNT(*) n FROM assistant_budget_reservations WHERE resource = ?1")
        .bind(`user_neurons:${a.userId}`)
        .first<{ n: number }>())!.n;
      return n;
    };
    await h.db
      .prepare("INSERT INTO assistant_budget (period, resource, reserved) VALUES ('2026-10', ?1, 5)")
      .bind(`user_neurons:${a.userId}`)
      .run();
    await h.db
      .prepare(
        "INSERT INTO assistant_budget_reservations (id, period, resource, amount, created_at) VALUES (?1, '2026-10', ?2, 5, '2026-10-04')",
      )
      .bind(randomUUID(), `user_neurons:${a.userId}`)
      .run();
    expect(await leftovers()).toBeGreaterThan(2);

    // re-auth: a WRONG password does not delete (deleting is irreversible; a stolen cookie is not enough)
    const wrongDel = await h.request(a.token, "DELETE", "/api/auth/me", { current_password: "senha-errada-9" });
    expect(wrongDel.status).toBe(401);
    for (const tbl of SCOPED_TABLES) expect(await count(tbl, a.userId)).toBeGreaterThan(0); // nothing deleted

    // deletes A's account through the real route (correct password)
    const del = await h.request(a.token, "DELETE", "/api/auth/me", { current_password: "corrente-azul-9" });
    expect(del.status).toBe(200);
    expect(del.json).toEqual({ ok: true }); // Existing clients keep the exact response contract.

    // A: EVERYTHING emptied, in every user_id-scoped table.
    for (const tbl of SCOPED_TABLES) expect(await count(tbl, a.userId)).toBe(0);
    expect(await leftovers(), "versões de sync e orçamento do Assistente da conta apagada").toBe(0);

    // A: the session died, so /me answers 401.
    const me = await h.request(a.token, "GET", "/api/auth/me");
    expect(me.status).toBe(401);

    // B: intact: account, categories, their source and the seeded rows are still there.
    expect(await count("users", b.userId)).toBe(1);
    expect(await count("categories", b.userId)).toBeGreaterThan(0);
    expect(await count("sources", b.userId)).toBe(1);
    const bSources = await h.request(b.token, "GET", "/api/sources");
    expect(bSources.status).toBe(200);
    expect(bSources.json.sources.some((s: { id: string }) => s.id === srcB)).toBe(true);

    // The item A created in B's source does NOT disappear (it belongs to owner B); only the AUTHORSHIP becomes
    // NULL.
    const survivor = await h.db
      .prepare("SELECT user_id, created_by FROM source_items WHERE id = ?1")
      .bind(itemAonB)
      .first<{ user_id: string; created_by: string | null }>();
    expect(survivor).not.toBeNull();
    expect(survivor!.user_id).toBe(b.userId);
    expect(survivor!.created_by).toBeNull();

    // B's membership in A's (deleted) source also disappeared.
    const orphanMembership = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1")
      .bind(srcA)
      .first<{ n: number }>();
    expect(orphanMembership?.n ?? 0).toBe(0);
  });
});

describe("CONTRACT · expected identity on deletion and sign-out", () => {
  it("never confirms guarded logout when revoking the server session fails", async () => {
    const user = await h.createUser("Synthetic revocation failure");
    await h.db
      .prepare(
        "CREATE TRIGGER fail_session_revoke BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'synthetic_revocation_failure'); END",
      )
      .run();
    try {
      const failed = await h.request(user.token, "POST", "/api/auth/logout", {}, { "X-Eutimea-Account": user.id });
      expect(failed.status).toBe(500);
      expect(failed.headers.get("set-cookie")).toBeNull();
      expect((await h.request(user.token, "GET", "/api/auth/me")).status).toBe(200);
    } finally {
      await h.db.prepare("DROP TRIGGER fail_session_revoke").run();
    }
  });

  it("rejects deletion with B's live session and expected A before effects, then confirms only A's deletion", async () => {
    const password = "corrente-azul-9";
    const a = await registerAndSession("expected-a@ex.com", password, "Expected A");
    const b = await registerAndSession("expected-b@ex.com", password, "Live B");
    await h.db.batch(
      [a, b].map((user) =>
        h.db
          .prepare(
            "INSERT INTO finance_subscriptions (id,user_id,name,amount_cents,currency,period) VALUES (?1,?2,'Synthetic guard',1990,'BRL','monthly')",
          )
          .bind(randomUUID(), user.userId),
      ),
    );
    const tables = ["users", "auth_identities", "sessions", "finance_subscriptions"];
    const before = await Promise.all(
      [a, b].map((user) => Promise.all(tables.map((table) => count(table, user.userId)))),
    );
    const headers = { "X-Eutimea-Account": a.userId };
    const mismatch = await h.request(b.token, "DELETE", "/api/auth/me", { current_password: password }, headers);
    expect(mismatch.status).toBe(409);
    expect(mismatch.json).toEqual({ error: "account_mismatch" });
    expect(mismatch.headers.get("set-cookie")).toBeNull();
    expect(
      await Promise.all([a, b].map((user) => Promise.all(tables.map((table) => count(table, user.userId))))),
    ).toEqual(before);
    expect((await h.request(a.token, "GET", "/api/auth/me")).status).toBe(200);
    expect((await h.request(b.token, "GET", "/api/auth/me")).status).toBe(200);

    const deleted = await h.request(a.token, "DELETE", "/api/auth/me", { current_password: password }, headers);
    expect(deleted.status).toBe(200);
    expect(deleted.json).toEqual({ ok: true, deleted_user_id: a.userId });
    expect(deleted.headers.get("set-cookie")).toBeNull(); // A late response must not erase a newer login's cookie.
    expect(await Promise.all(tables.map((table) => count(table, a.userId)))).toEqual(tables.map(() => 0));
    expect(await Promise.all(tables.map((table) => count(table, b.userId)))).toEqual(before[1]);
    expect((await h.request(a.token, "GET", "/api/auth/me")).status).toBe(401);
    expect((await h.request(b.token, "GET", "/api/auth/me")).status).toBe(200);
  }, 30_000);

  it("rejects logout with B's live session and expected A, while matching and legacy logout keep their contracts", async () => {
    const a = await h.createUser("Expected logout A"),
      b = await h.createUser("Live logout B");
    const headers = { "X-Eutimea-Account": a.id };
    const mismatch = await h.request(b.token, "POST", "/api/auth/logout", {}, headers);
    expect(mismatch.status).toBe(409);
    expect(mismatch.json).toEqual({ error: "account_mismatch" });
    expect(mismatch.headers.get("set-cookie")).toBeNull();
    expect((await h.request(a.token, "GET", "/api/auth/me")).status).toBe(200);
    expect((await h.request(b.token, "GET", "/api/auth/me")).status).toBe(200);

    const matched = await h.request(a.token, "POST", "/api/auth/logout", {}, headers);
    expect(matched.status).toBe(200);
    expect(matched.json).toEqual({ ok: true });
    expect(matched.headers.get("set-cookie")).toBeNull();
    expect((await h.request(a.token, "GET", "/api/auth/me")).status).toBe(401);
    expect((await h.request(b.token, "GET", "/api/auth/me")).status).toBe(200);
    expect(await count("users", a.id)).toBe(1);

    const legacy = await h.request(b.token, "POST", "/api/auth/logout", {});
    expect(legacy.status).toBe(200);
    expect(legacy.json).toEqual({ ok: true });
    expect(legacy.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await h.request(b.token, "GET", "/api/auth/me")).status).toBe(401);
  });

  it("never authorizes deletion from the header and permits logout without a live session", async () => {
    const a = await h.createUser("Live header-only target"),
      expired = await h.createUser("Expired logout session");
    const headers = { "X-Eutimea-Account": a.id };
    const denied = await h.request(null, "DELETE", "/api/auth/me", {}, headers);
    expect(denied.status).toBe(401);
    expect(denied.json).toEqual({ error: "unauthorized" });
    const missing = await h.request(null, "POST", "/api/auth/logout", {}, headers);
    expect(missing.status).toBe(200);
    expect(missing.json).toEqual({ ok: true });

    await h.db
      .prepare("UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE user_id=?1")
      .bind(expired.id)
      .run();
    const ended = await h.request(expired.token, "POST", "/api/auth/logout", {}, headers);
    expect(ended.status).toBe(200);
    expect(ended.json).toEqual({ ok: true });
    expect(await count("sessions", expired.id)).toBe(0);
    expect((await h.request(a.token, "GET", "/api/auth/me")).status).toBe(200);
    expect(await count("users", a.id)).toBe(1);
  });
});

describe("CONTRACT · sign out of other devices", () => {
  it("ends only the other sessions of the same account; this one and those of another account remain", async () => {
    const a = await h.createUser(),
      b = await h.createUser();
    const other = `sess-${randomUUID().replace(/-/g, "")}`;
    await h.db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
      .bind(await hashToken(other), a.id, new Date(Date.now() + 86_400_000).toISOString())
      .run();
    const res = await h.request(a.token, "POST", "/api/auth/logout-others", {});
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, ended: 1 });
    expect((await h.request(a.token, "GET", "/api/auth/me")).status).toBe(200);
    expect((await h.request(other, "GET", "/api/auth/me")).status).toBe(401);
    expect((await h.request(b.token, "GET", "/api/auth/me")).status).toBe(200);
    expect((await h.request("", "POST", "/api/auth/logout-others", {})).status).toBe(401);
  });
});

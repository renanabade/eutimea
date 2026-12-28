// tests/themeClaims.test.ts: CONTRACT of THEME RESCUE (N23), the foundation of "whoever used a theme keeps it
// forever". Speaks real HTTP to the Worker over an ephemeral D1.
// What is proven:
//   1. Sign-up seeds the claim for the initial theme ('tinta', 2026-09-03); the response includes theme_claims.
//   2. Applying the free theme (PATCH /me) creates the durable claim.
//   3. Idempotency: reapplying does NOT duplicate (INSERT OR IGNORE on UNIQUE(user_id, theme)).
//   4. A PATCH that does not touch the theme (currency only) does not invent a claim.
//   5. Retroactive: GET /me seeds the claim of the CURRENT theme for whoever did not have one yet (deploy of the
//      foundation).
//   6. Scope by user_id (CONTRACTS §9): one person's claim does not leak to another.
//   7. Cascade: deleting the account wipes its claims and touches nobody else's.
//
// 2026-09-03 · WHAT CHANGED HERE, and why. This file used MADE-UP theme names ("ametista", "carvao"), which went
// unnoticed because PATCH /me accepted any string. With paid themes in place, the route started validating, and
// those names became 422. Replaced with real FREE themes. Since 2026-09-22 only Tinta is free; Linho (`neutro`)
// moved to the Premium catalog with vested rights granted by migration 0076. The regime for PAID themes (who can,
// who has vested rights, and why subscribing does not become a claim) lives in tests/premiumThemes.test.ts.
//
// NOTE rate limit: /auth/register is limited to 5/60s per IP (every test lands in `register:local`). That is why
// only the cases that prove SIGN-UP use the real route; the others use createUser (direct insert) + UPDATE of the
// theme in the database, and force the seeding through the real path (GET/PATCH /me).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { registeredUser, makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

/** Registers through the real route (born with theme='tinta') and returns a live session. */
async function registerAndSession(email: string, password: string, name: string) {
  const res = await h.request(null, "POST", "/api/auth/register", {
    email,
    password,
    display_name: name,
    locale: "pt",
  });
  expect(res.status).toBe(201);
  const userId = (await registeredUser(h, email)).id;
  const token = `sess-${randomUUID().replace(/-/g, "")}`;
  await h.db
    .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
    .bind(await hashToken(token), userId, new Date(Date.now() + 86_400_000).toISOString())
    .run();
  return { userId, token, register: await h.request(token, "GET", "/api/auth/me") };
}

/** Raw account (no sign-up): forces a theme straight into the database, without seeding a claim yet. */
async function userWithTheme(name: string, theme: string): Promise<TestUser> {
  const u = await h.createUser(name);
  await h.db.prepare("UPDATE users SET theme = ?1 WHERE id = ?2").bind(theme, u.id).run();
  return u;
}

async function claimRows(userId: string): Promise<string[]> {
  const r = await h.db
    .prepare("SELECT theme FROM theme_claims WHERE user_id = ?1 ORDER BY theme")
    .bind(userId)
    .all<{ theme: string }>();
  return (r.results ?? []).map((x) => x.theme);
}

describe("CONTRACT · theme redemption", () => {
  it("sign-up already seeds the initial theme and the response includes theme_claims", async () => {
    const { userId, register } = await registerAndSession("nasce@ex.com", "corrente-azul-9", "Nasce");
    expect(register.json.user.theme).toBe("tinta");
    expect(register.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(userId)).toEqual(["tinta"]);
  });

  it("applying the free theme (PATCH /me) creates the durable claim", async () => {
    const u = await userWithTheme("Troca", "base-dark");
    const patch = await h.request(u.token, "PATCH", "/api/auth/me", { theme: "tinta" });
    expect(patch.status).toBe(200);
    expect(patch.json.user.theme).toBe("tinta");
    expect(patch.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(u.id)).toEqual(["tinta"]);
  });

  it("is idempotent: reapplying the free theme does not duplicate the claim", async () => {
    const u = await userWithTheme("Idem", "tinta");
    // GET /me seeds the current theme ('tinta') through the real path
    expect((await h.request(u.token, "GET", "/api/auth/me")).json.user.theme_claims).toEqual(["tinta"]);

    for (let i = 0; i < 4; i++) {
      const r = await h.request(u.token, "PATCH", "/api/auth/me", { theme: "tinta" });
      expect(r.status).toBe(200);
    }
    expect(await claimRows(u.id)).toEqual(["tinta"]);
    const count = await h.db
      .prepare("SELECT COUNT(*) AS n FROM theme_claims WHERE user_id = ?1")
      .bind(u.id)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it("a PATCH that does not touch the theme (currency only) does not invent a claim", async () => {
    const u = await userWithTheme("Moeda", "tinta");
    await h.request(u.token, "GET", "/api/auth/me"); // seeds 'tinta'
    const r = await h.request(u.token, "PATCH", "/api/auth/me", { currency: "USD" });
    expect(r.status).toBe(200);
    expect(r.json.user.currency).toBe("USD");
    expect(await claimRows(u.id)).toEqual(["tinta"]); // only the current one follows
  });

  it("retroactive: GET /me seeds the current theme's claim for whoever did not have it yet", async () => {
    const u = await userWithTheme("Legado", "tinta");
    expect(await claimRows(u.id)).toEqual([]); // nothing unlocked yet

    const me = await h.request(u.token, "GET", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(u.id)).toEqual(["tinta"]); // seeded on read
  });

  // 2026-09-03: the other side of the same coin. The self-heal above is what gave vested rights to whoever already
  // used a theme, and it can NO longer apply to paid themes, otherwise it would be enough to be on a Premium theme
  // (with the plan active) and open the app to walk away with it for free forever. The one that freezes the
  // Jade/Amethyst right is migrations/0049, only once, in an auditable way.
  it("the self-heal does NOT seed a Premium theme, not even for someone using one", async () => {
    const u = await userWithTheme("Assinante", "cosmos");
    await h.db
      .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, 'ai:assistant', 'test')")
      .bind(randomUUID(), u.id)
      .run();

    const me = await h.request(u.token, "GET", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.json.user.theme, "o tema segue aplicado — ela pode usar, pelo plano").toBe("cosmos");
    expect(await claimRows(u.id), "usar com plano ativo não pode virar claim permanente").toEqual([]);
  });

  it("scope by user_id: one person's claim does not leak to another (§9)", async () => {
    const a = await userWithTheme("A", "tinta");
    const b = await userWithTheme("B", "tinta");

    await h.request(a.token, "GET", "/api/auth/me");

    expect(await claimRows(a.id)).toEqual(["tinta"]);
    expect(await claimRows(b.id)).toEqual([]);

    const meB = await h.request(b.token, "GET", "/api/auth/me");
    expect(meB.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(a.id)).toEqual(["tinta"]);
  });

  it("cascade: deleting the account wipes its claims and touches nobody else's", async () => {
    const a = await userWithTheme("Del", "tinta");
    const b = await userWithTheme("Fica", "tinta");
    await h.request(a.token, "GET", "/api/auth/me");
    await h.request(b.token, "GET", "/api/auth/me");

    expect((await claimRows(a.id)).length).toBeGreaterThan(0);

    // test account with no password identity (createUser): re-auth is skipped, but the route requires a JSON body
    // (zValidator); send an empty {}.
    const del = await h.request(a.token, "DELETE", "/api/auth/me", {});
    expect(del.status).toBe(200);

    expect(await claimRows(a.id)).toEqual([]); // A: claims zerados
    expect(await claimRows(b.id)).toEqual(["tinta"]); // B: untouched
  });
});

// tests/premiumThemes.test.ts: VESTED RIGHTS, and the gate that makes the paywall exist.
//
// Two things were born together on 2026-09-03 and only make sense with each other:
//
//   1. Jade (`firelink`) and Amethyst (`cosmos`) became paid. Whoever already used them must NOT lose access: it is
//      the promise written in migrations/0018 ever since theme_claims exists.
//   2. `PATCH /me` started validating the theme. Before, it accepted ANY string, including one that does not exist:
//      with a paid theme, that would make the paywall CSS only, since a PATCH would be enough.
//
// The matrix here is the product's, not the code's: new free account, old account with a Jade claim, old account
// with an Amethyst claim, Premium account, and an account that WAS Premium.
//
// About migration 0049: the harness brings up an EMPTY D1, so it runs over zero rows and would pass green without
// proving anything. That is why the backfill case SEEDS the account first: it is the only way to exercise what it
// really does.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeHarness, type Harness } from "./helpers/worker";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { FREE_THEMES, PREMIUM_THEMES, canUseTheme } from "../shared/themes";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

const claimSql = readFileSync("migrations/0049_theme_claims_backfill.sql", "utf8");
const linhoClaimSql = readFileSync("migrations/0076_linho_premium_claims.sql", "utf8");

async function claimsDe(userId: string): Promise<string[]> {
  const r = await h.db
    .prepare("SELECT theme FROM theme_claims WHERE user_id = ?1 ORDER BY theme")
    .bind(userId)
    .all<{ theme: string }>();
  return r.results.map((x) => x.theme);
}
const setTema = (token: string, theme: string) => h.request(token, "PATCH", "/api/auth/me", { theme });
async function darPlano(userId: string) {
  await h.db
    .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, ?3, 'test')")
    .bind(randomUUID(), userId, PLAN_KEY)
    .run();
}
async function darClaim(userId: string, theme: string) {
  await h.db
    .prepare("INSERT INTO theme_claims (id, user_id, theme, origin) VALUES (?1, ?2, ?3, 'pre_paywall')")
    .bind(randomUUID(), userId, theme)
    .run();
}

describe("themes · new FREE account", () => {
  it("Tinta, Linho and Nord free; the other eight in the Premium catalog (#90)", () => {
    expect(FREE_THEMES).toEqual(["tinta", "neutro", "nord"]);
    expect(PREMIUM_THEMES).toHaveLength(8);
    expect(PREMIUM_THEMES).not.toContain("neutro");
  });

  it("uses the free ones at will", async () => {
    const u = await h.createUser("Grátis");
    for (const th of FREE_THEMES) {
      const r = await setTema(u.token, th);
      expect(r.status, th).toBe(200);
      expect(r.json.user.theme).toBe(th);
    }
  });

  it("is blocked from EVERY Premium theme, including Jade and Amethyst, which used to be free", async () => {
    const u = await h.createUser("Grátis2");
    const temaAntes = (await h.request(u.token, "GET", "/api/auth/me")).json.user.theme as string;
    for (const th of PREMIUM_THEMES) {
      const r = await setTema(u.token, th);
      expect(r.status, `${th} deveria ser recusado`).toBe(402);
      expect(r.json.error).toBe("premium_required");
    }
    // and the account theme did NOT change because of the attempt. (It compares with the value from BEFORE instead
    // of pinning "tinta": h.createUser inserts straight into the table and inherits the schema default, which is
    // the 'base-dark' placeholder. The one that writes 'tinta' is the sign-up route, exercised in
    // tests/seed.test.ts. What matters here is that no 402 touched the data.)
    const me = await h.request(u.token, "GET", "/api/auth/me");
    expect(me.json.user.theme).toBe(temaAntes);
  });

  it("a nonexistent theme is 422, not 402: not a paywall, it is invalid data", async () => {
    const u = await h.createUser("Grátis3");
    const r = await setTema(u.token, "ametista"); // screen label, was never a key
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("unknown_theme");
  });

  it("checking access does NOT unlock: a 402 cannot leave a claim behind", async () => {
    const u = await h.createUser("Grátis4");
    await setTema(u.token, "cosmos");
    await setTema(u.token, "cosmos");
    expect(await claimsDe(u.id)).not.toContain("cosmos");
  });
});

describe("themes · VESTED RIGHTS (what migration 0049 freezes)", () => {
  it("0049 gives a claim to whoever used Jade or Amethyst, and ignores the rest", async () => {
    const jade = await h.createUser("Antiga Jade");
    const ametista = await h.createUser("Antiga Ametista");
    const livre = await h.createUser("Antiga Papel");
    await h.db.batch([
      h.db.prepare("UPDATE users SET theme = 'firelink' WHERE id = ?1").bind(jade.id),
      h.db.prepare("UPDATE users SET theme = 'cosmos' WHERE id = ?1").bind(ametista.id),
      h.db.prepare("UPDATE users SET theme = 'papel' WHERE id = ?1").bind(livre.id),
    ]);

    // the migration body, run over real data (the harness brings up an empty database)
    const corpo = claimSql
      .split("\n")
      .filter((l) => !l.trim().startsWith("--") && !l.includes("PRAGMA"))
      .join("\n");
    await h.db.prepare(corpo).run();

    expect(await claimsDe(jade.id)).toContain("firelink");
    expect(await claimsDe(ametista.id)).toContain("cosmos");
    expect(await claimsDe(livre.id), "tema livre não precisa de claim").toEqual([]);

    // IDEMPOTENT: running again does not duplicate (UNIQUE(user_id, theme) + INSERT OR IGNORE)
    await h.db.prepare(corpo).run();
    expect(await claimsDe(jade.id)).toEqual(["firelink"]);
  });

  it("FREE account with an Abissal claim: uses it, switches, and COMES BACK, paying nothing", async () => {
    const u = await h.createUser("Legado Abissal");
    await darClaim(u.id, "firelink");

    expect((await setTema(u.token, "firelink")).status).toBe(200);
    expect((await setTema(u.token, "tinta")).status).toBe(200);
    const volta = await setTema(u.token, "firelink");
    expect(volta.status, "voltar ao tema de direito adquirido tem que funcionar").toBe(200);
    expect(volta.json.user.theme).toBe("firelink");

    // and the claim does NOT spread: having Abissal does not open the Premium catalog
    expect((await setTema(u.token, "mono")).status).toBe(402);
  });

  it("FREE account with an Amethyst claim: same guarantee", async () => {
    const u = await h.createUser("Legado Ametista");
    await darClaim(u.id, "cosmos");
    expect((await setTema(u.token, "cosmos")).status).toBe(200);
    expect((await setTema(u.token, "firelink")).status).toBe(402);
  });

  it("0076 keeps writing the Linho claim, and Linho is now free for everyone", async () => {
    const antiga = await h.createUser("Antiga Linho");
    const nova = await h.createUser("Nova Tinta");
    await h.db.prepare("UPDATE users SET theme = 'neutro' WHERE id = ?1").bind(antiga.id).run();

    const corpo = linhoClaimSql
      .split("\n")
      .filter((l) => !l.trim().startsWith("--") && !l.includes("PRAGMA"))
      .join("\n");
    await h.db.prepare(corpo).run();

    expect(await claimsDe(antiga.id)).toContain("neutro");
    expect(await claimsDe(nova.id)).not.toContain("neutro");
    expect((await setTema(antiga.token, "neutro")).status).toBe(200);
    expect((await setTema(nova.token, "neutro")).status).toBe(200);

    await h.db.prepare(corpo).run();
    expect((await claimsDe(antiga.id)).filter((theme) => theme === "neutro")).toHaveLength(1);
  });
});

describe("themes · PREMIUM account and what happens afterwards", () => {
  it("with the plan active, uses any Premium theme", async () => {
    const u = await h.createUser("Assinante");
    await darPlano(u.id);
    for (const th of PREMIUM_THEMES) {
      expect((await setTema(u.token, th)).status, th).toBe(200);
      const current = await h.request(u.token, "GET", "/api/auth/me");
      expect(current.json.user.theme, `${th} persists across reads`).toBe(th);
    }
  });

  it("using a Premium theme during the subscription does NOT become a permanent right", async () => {
    // the case the product decision forbids: subscribe for a month, browse the catalog and leave owning it
    const u = await h.createUser("Passeadora");
    await darPlano(u.id);
    for (const th of PREMIUM_THEMES) await setTema(u.token, th);
    expect(await claimsDe(u.id), "nenhum tema pago pode ter virado claim").toEqual([]);
  });

  it("plan canceled: the Premium catalog closes, and a legacy claim survives", async () => {
    const u = await h.createUser("Cancelada");
    await darClaim(u.id, "cosmos"); // already had Amethyst from before
    await darPlano(u.id);
    expect((await setTema(u.token, "mono")).status).toBe(200);

    await h.db.prepare("DELETE FROM entitlements WHERE user_id = ?1").bind(u.id).run();

    for (const th of PREMIUM_THEMES.filter((theme) => theme !== "cosmos")) {
      expect((await setTema(u.token, th)).status, `${th} fecha sem plano`).toBe(402);
    }
    expect((await setTema(u.token, "cosmos")).status, "o claim é permanente").toBe(200);
    expect((await setTema(u.token, "tinta")).status).toBe(200);
  });
});

describe("themes · the pure rule matches the server", () => {
  it("canUseTheme answers the same as the route, in all four cases", () => {
    expect(canUseTheme("tinta", { claims: [], premiumThemes: false })).toBe(true);
    expect(canUseTheme("neutro", { claims: [], premiumThemes: false })).toBe(true);
    expect(canUseTheme("aurora", { claims: [], premiumThemes: false })).toBe(false);
    expect(canUseTheme("neutro", { claims: ["neutro"], premiumThemes: false })).toBe(true);
    expect(canUseTheme("cosmos", { claims: [], premiumThemes: false })).toBe(false);
    expect(canUseTheme("cosmos", { claims: ["cosmos"], premiumThemes: false })).toBe(true);
    expect(canUseTheme("cosmos", { claims: [], premiumThemes: true })).toBe(true);
    expect(canUseTheme("inexistente", { claims: [], premiumThemes: true })).toBe(false);
  });
});

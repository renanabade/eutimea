// tests/entitlements.test.ts: WHO CAN DO WHAT, and why the answer is not "does it have ai:assistant?".
//
// The Assistant was the first paid thing in eutimea, so the access check of the whole product had literally become
// `hasEntitlement(db, userId, "ai:assistant")`. With the SAME plan now granting Assistant, Finance and Premium
// themes, deciding whether someone can open Finance by asking whether they "have ai:assistant" couples two things
// that only go together by accident.
//
// This file ties down the three properties that hold the separation:
//
// 1. COMPATIBILITY. The row Stripe has written since launch is still THE PLAN: whoever already pays loses nothing,
//    and no migration was needed.
// 2. STANDALONE FEATURE. A `feature:<x>` entitlement opens only that feature, without touching billing.
// 3. THE KEY NAME DOES NOT LEAK. No route outside worker/lib/ asks for `ai:assistant`.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { PLAN_KEY, featureKey, featureMap, hasFeature, hasPlan, PREMIUM_FEATURES } from "../worker/lib/entitlements";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function dar(userId: string, key: string, expiresAt: string | null = null) {
  await h.db
    .prepare("INSERT INTO entitlements (id, user_id, key, source, expires_at) VALUES (?1, ?2, ?3, 'test', ?4)")
    .bind(randomUUID(), userId, key, expiresAt)
    .run();
}

describe("entitlements · the plan grants features", () => {
  it("with nothing, the account opens no paid feature", async () => {
    const u = await h.createUser("Gratuita");
    expect(await hasPlan(h.db, u.id)).toBe(false);
    for (const f of PREMIUM_FEATURES) expect(await hasFeature(h.db, u.id, f), f).toBe(false);
    expect(await featureMap(h.db, u.id)).toEqual({
      assistant: false,
      finance: false,
      themes: false,
      statistics: false,
    });
  });

  it("COMPATIBILITY · the row Stripe already wrote opens all four features", async () => {
    // this is the case that guarantees whoever pays today lost nothing when Finance was born
    const u = await h.createUser("Assinante");
    await dar(u.id, PLAN_KEY);
    expect(await featureMap(h.db, u.id)).toEqual({ assistant: true, finance: true, themes: true, statistics: true });
  });

  it("a STANDALONE entitlement opens only its feature: the way to sell a single thing", async () => {
    const u = await h.createUser("Avulsa");
    await dar(u.id, featureKey("finance"));
    expect(await hasFeature(h.db, u.id, "finance")).toBe(true);
    expect(await hasFeature(h.db, u.id, "assistant")).toBe(false);
    expect(await hasFeature(h.db, u.id, "themes")).toBe(false);
    expect(await hasFeature(h.db, u.id, "statistics")).toBe(false);
    expect(await hasPlan(h.db, u.id), "direito avulso não é o plano").toBe(false);
  });

  it("an EXPIRED entitlement does not count (Pix buys days, and days run out)", async () => {
    const u = await h.createUser("Vencida");
    await dar(u.id, PLAN_KEY, "2020-01-01 00:00:00");
    expect(await hasPlan(h.db, u.id)).toBe(false);
    expect(await featureMap(h.db, u.id)).toEqual({
      assistant: false,
      finance: false,
      themes: false,
      statistics: false,
    });
  });

  it("one account's entitlement does not count for another (CONTRACTS §9)", async () => {
    const paga = await h.createUser("Paga");
    const outra = await h.createUser("Outra");
    await dar(paga.id, PLAN_KEY);
    expect(await hasFeature(h.db, paga.id, "finance")).toBe(true);
    expect(await hasFeature(h.db, outra.id, "finance")).toBe(false);
  });
});

describe("entitlements · GET /billing/status sends the map to the client", () => {
  it("responds with `features` alongside the status, without losing the old field", async () => {
    const u = await h.createUser("Status");
    await dar(u.id, PLAN_KEY);
    const r = await h.request(u.token, "GET", "/api/billing/status");
    expect(r.status).toBe(200);
    expect(r.json.features).toEqual({ assistant: true, finance: true, themes: true, statistics: true });
    // `entitlement` is the historical field: it keeps answering, so an old cached client does not break
    expect(r.json.entitlement).toBe("assistant");
  });

  it("a free account gets the whole map as false, not an error", async () => {
    const u = await h.createUser("Grátis");
    const r = await h.request(u.token, "GET", "/api/billing/status");
    expect(r.status).toBe(200);
    expect(r.json.features).toEqual({ assistant: false, finance: false, themes: false, statistics: false });
    expect(r.json.status).toBe("free");
  });
});

describe("entitlements · the historical key does not leak", () => {
  // The module's STRUCTURAL guard. Without it, the next paid feature is born again asking "does this account have
  // ai:assistant?", which is exactly the coupling this block undid.
  it("no route asks for the plan key; only worker/lib/ knows it", () => {
    const dir = "worker/routes";
    const culpados: string[] = [];
    for (const arquivo of readdirSync(dir)) {
      if (!arquivo.endsWith(".ts")) continue;
      if (readFileSync(join(dir, arquivo), "utf8").includes("ai:assistant")) culpados.push(arquivo);
    }
    expect(culpados, "rota perguntando pela chave em vez de pela feature").toEqual([]);
  });

  it("the client does not know the key either: it reads `features`", () => {
    const dir = "src/lib";
    for (const arquivo of readdirSync(dir)) {
      if (!arquivo.endsWith(".ts")) continue;
      expect(readFileSync(join(dir, arquivo), "utf8"), arquivo).not.toContain("ai:assistant");
    }
  });
});

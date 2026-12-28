// tests/entitlements.test.ts — QUEM PODE O QUÊ, e por que a resposta não é "tem ai:assistant?".
//
// O Assistente foi a primeira coisa paga do eutimea, e por isso a checagem de acesso do produto
// inteiro tinha virado literalmente `hasEntitlement(db, userId, "ai:assistant")`. Com o MESMO
// plano passando a dar Assistente, Financeiro e temas Premium, decidir se alguém abre o Financeiro
// perguntando se ela "tem ai:assistant" acopla duas coisas que só por acidente andam juntas.
//
// Este arquivo amarra as três propriedades que sustentam a separação:
//
//   1. COMPATIBILIDADE. A linha que a Stripe grava desde o lançamento continua sendo O PLANO —
//      quem já paga não perde nada, e nenhuma migration foi necessária.
//   2. FEATURE AVULSA. Um direito `feature:<x>` abre só aquele recurso, sem tocar em billing.
//   3. O NOME DA CHAVE NÃO VAZA. Nenhuma rota fora de worker/lib/ pergunta por `ai:assistant`.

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

describe("entitlements · o plano concede features", () => {
  it("sem nada, a conta não abre nenhuma feature paga", async () => {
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

  it("COMPATIBILIDADE · a linha que a Stripe já gravava abre as quatro features", async () => {
    // é este caso que garante que quem paga hoje não perdeu nada quando o Financeiro nasceu
    const u = await h.createUser("Assinante");
    await dar(u.id, PLAN_KEY);
    expect(await featureMap(h.db, u.id)).toEqual({ assistant: true, finance: true, themes: true, statistics: true });
  });

  it("direito AVULSO abre só a sua feature — o caminho de vender uma coisa só", async () => {
    const u = await h.createUser("Avulsa");
    await dar(u.id, featureKey("finance"));
    expect(await hasFeature(h.db, u.id, "finance")).toBe(true);
    expect(await hasFeature(h.db, u.id, "assistant")).toBe(false);
    expect(await hasFeature(h.db, u.id, "themes")).toBe(false);
    expect(await hasFeature(h.db, u.id, "statistics")).toBe(false);
    expect(await hasPlan(h.db, u.id), "direito avulso não é o plano").toBe(false);
  });

  it("direito VENCIDO não vale (o Pix compra dias, e dia acaba)", async () => {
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

  it("direito de uma conta não vale pra outra (CONTRACTS §9)", async () => {
    const paga = await h.createUser("Paga");
    const outra = await h.createUser("Outra");
    await dar(paga.id, PLAN_KEY);
    expect(await hasFeature(h.db, paga.id, "finance")).toBe(true);
    expect(await hasFeature(h.db, outra.id, "finance")).toBe(false);
  });
});

describe("entitlements · GET /billing/status leva o mapa pro cliente", () => {
  it("responde `features` junto do status, sem perder o campo antigo", async () => {
    const u = await h.createUser("Status");
    await dar(u.id, PLAN_KEY);
    const r = await h.request(u.token, "GET", "/api/billing/status");
    expect(r.status).toBe(200);
    expect(r.json.features).toEqual({ assistant: true, finance: true, themes: true, statistics: true });
    // `entitlement` é o campo histórico: continua respondendo, pra cliente velho em cache não quebrar
    expect(r.json.entitlement).toBe("assistant");
  });

  it("conta grátis recebe o mapa todo em false — e não um erro", async () => {
    const u = await h.createUser("Grátis");
    const r = await h.request(u.token, "GET", "/api/billing/status");
    expect(r.status).toBe(200);
    expect(r.json.features).toEqual({ assistant: false, finance: false, themes: false, statistics: false });
    expect(r.json.status).toBe("free");
  });
});

describe("entitlements · a chave histórica não vaza", () => {
  // A guarda ESTRUTURAL do módulo. Sem ela, a próxima feature paga volta a nascer perguntando
  // "essa conta tem ai:assistant?" — que é exatamente o acoplamento que este bloco desfez.
  it("nenhuma rota pergunta pela chave do plano; só worker/lib/ a conhece", () => {
    const dir = "worker/routes";
    const culpados: string[] = [];
    for (const arquivo of readdirSync(dir)) {
      if (!arquivo.endsWith(".ts")) continue;
      if (readFileSync(join(dir, arquivo), "utf8").includes("ai:assistant")) culpados.push(arquivo);
    }
    expect(culpados, "rota perguntando pela chave em vez de pela feature").toEqual([]);
  });

  it("o cliente também não conhece a chave — ele lê `features`", () => {
    const dir = "src/lib";
    for (const arquivo of readdirSync(dir)) {
      if (!arquivo.endsWith(".ts")) continue;
      expect(readFileSync(join(dir, arquivo), "utf8"), arquivo).not.toContain("ai:assistant");
    }
  });
});

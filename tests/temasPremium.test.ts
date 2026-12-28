// tests/temasPremium.test.ts — O DIREITO ADQUIRIDO, e o gate que faz o paywall existir.
//
// Duas coisas nascem juntas em 2026-09-03 e só fazem sentido uma com a outra:
//
//   1. Jade (`firelink`) e Ametista (`cosmos`) viraram pagos. Quem já os usava NÃO pode perder o
//      acesso — é a promessa escrita em migrations/0018 desde que theme_claims existe.
//   2. O `PATCH /me` passou a validar o tema. Antes ele aceitava QUALQUER string, inclusive uma
//      que não existe: com tema pago, isso faria o paywall ser só CSS — bastaria um PATCH.
//
// A matriz aqui é a do produto, não a do código: conta nova grátis, conta antiga com claim de
// Jade, conta antiga com claim de Ametista, conta Premium, e conta que ERA Premium.
//
// Sobre a migration 0049: o harness sobe D1 VAZIO, então ela roda sobre zero linhas e passaria
// verde sem provar nada. Por isso o caso do backfill SEMEIA a conta antes — é a única forma de
// exercitar o que ela faz de verdade.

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

describe("temas · conta GRÁTIS nova", () => {
  it("Tinta, Linho e Nord livres; os outros oito no catálogo Premium (#90)", () => {
    expect(FREE_THEMES).toEqual(["tinta", "neutro", "nord"]);
    expect(PREMIUM_THEMES).toHaveLength(8);
    expect(PREMIUM_THEMES).not.toContain("neutro");
  });

  it("usa os livres à vontade", async () => {
    const u = await h.createUser("Grátis");
    for (const th of FREE_THEMES) {
      const r = await setTema(u.token, th);
      expect(r.status, th).toBe(200);
      expect(r.json.user.theme).toBe(th);
    }
  });

  it("é barrada em TODO tema Premium — inclusive Jade e Ametista, que já foram livres", async () => {
    const u = await h.createUser("Grátis2");
    const temaAntes = (await h.request(u.token, "GET", "/api/auth/me")).json.user.theme as string;
    for (const th of PREMIUM_THEMES) {
      const r = await setTema(u.token, th);
      expect(r.status, `${th} deveria ser recusado`).toBe(402);
      expect(r.json.error).toBe("premium_required");
    }
    // e o tema da conta NÃO mudou por causa da tentativa. (Compara com o valor de ANTES em vez
    // de fixar "tinta": h.createUser insere direto na tabela e herda o default do schema, que é o
    // placeholder 'base-dark' — quem grava 'tinta' é a rota de cadastro, exercitada em
    // tests/seed.test.ts. O que importa aqui é que nenhum 402 mexeu no dado.)
    const me = await h.request(u.token, "GET", "/api/auth/me");
    expect(me.json.user.theme).toBe(temaAntes);
  });

  it("tema inexistente é 422, não 402 — não é paywall, é dado inválido", async () => {
    const u = await h.createUser("Grátis3");
    const r = await setTema(u.token, "ametista"); // rótulo de tela, nunca foi chave
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("unknown_theme");
  });

  it("checar acesso NÃO destrava: um 402 não pode deixar claim pra trás", async () => {
    const u = await h.createUser("Grátis4");
    await setTema(u.token, "cosmos");
    await setTema(u.token, "cosmos");
    expect(await claimsDe(u.id)).not.toContain("cosmos");
  });
});

describe("temas · DIREITO ADQUIRIDO (o que a migration 0049 congela)", () => {
  it("a 0049 dá claim a quem usava Jade ou Ametista, e ignora o resto", async () => {
    const jade = await h.createUser("Antiga Jade");
    const ametista = await h.createUser("Antiga Ametista");
    const livre = await h.createUser("Antiga Papel");
    await h.db.batch([
      h.db.prepare("UPDATE users SET theme = 'firelink' WHERE id = ?1").bind(jade.id),
      h.db.prepare("UPDATE users SET theme = 'cosmos' WHERE id = ?1").bind(ametista.id),
      h.db.prepare("UPDATE users SET theme = 'papel' WHERE id = ?1").bind(livre.id),
    ]);

    // o corpo da migration, rodado sobre dados de verdade (o harness sobe o banco vazio)
    const corpo = claimSql
      .split("\n")
      .filter((l) => !l.trim().startsWith("--") && !l.includes("PRAGMA"))
      .join("\n");
    await h.db.prepare(corpo).run();

    expect(await claimsDe(jade.id)).toContain("firelink");
    expect(await claimsDe(ametista.id)).toContain("cosmos");
    expect(await claimsDe(livre.id), "tema livre não precisa de claim").toEqual([]);

    // IDEMPOTENTE: rodar de novo não duplica (UNIQUE(user_id, theme) + INSERT OR IGNORE)
    await h.db.prepare(corpo).run();
    expect(await claimsDe(jade.id)).toEqual(["firelink"]);
  });

  it("conta GRÁTIS com claim do Abissal: usa, troca, e VOLTA — sem pagar nada", async () => {
    const u = await h.createUser("Legado Abissal");
    await darClaim(u.id, "firelink");

    expect((await setTema(u.token, "firelink")).status).toBe(200);
    expect((await setTema(u.token, "tinta")).status).toBe(200);
    const volta = await setTema(u.token, "firelink");
    expect(volta.status, "voltar ao tema de direito adquirido tem que funcionar").toBe(200);
    expect(volta.json.user.theme).toBe("firelink");

    // e o claim NÃO se espalha: ter o Abissal não abre o catálogo Premium
    expect((await setTema(u.token, "mono")).status).toBe(402);
  });

  it("conta GRÁTIS com claim de Ametista: mesma garantia", async () => {
    const u = await h.createUser("Legado Ametista");
    await darClaim(u.id, "cosmos");
    expect((await setTema(u.token, "cosmos")).status).toBe(200);
    expect((await setTema(u.token, "firelink")).status).toBe(402);
  });

  it("a 0076 continua gravando o claim de Linho, e Linho agora é livre para todos", async () => {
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

describe("temas · conta PREMIUM e o que acontece depois", () => {
  it("com o plano de pé, usa qualquer tema Premium", async () => {
    const u = await h.createUser("Assinante");
    await darPlano(u.id);
    for (const th of PREMIUM_THEMES) {
      expect((await setTema(u.token, th)).status, th).toBe(200);
      const current = await h.request(u.token, "GET", "/api/auth/me");
      expect(current.json.user.theme, `${th} persists across reads`).toBe(th);
    }
  });

  it("usar um tema Premium durante a assinatura NÃO vira direito eterno", async () => {
    // o caso que a decisão de produto proíbe: assinar um mês, passear pelo catálogo e sair dono
    const u = await h.createUser("Passeadora");
    await darPlano(u.id);
    for (const th of PREMIUM_THEMES) await setTema(u.token, th);
    expect(await claimsDe(u.id), "nenhum tema pago pode ter virado claim").toEqual([]);
  });

  it("plano cancelado: o catálogo Premium fecha, e um claim legado sobrevive", async () => {
    const u = await h.createUser("Cancelada");
    await darClaim(u.id, "cosmos"); // ela já tinha Ametista de antes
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

describe("temas · a regra pura bate com o servidor", () => {
  it("canUseTheme responde o mesmo que a rota, nos quatro casos", () => {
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

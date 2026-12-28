// tests/themeClaims.test.ts — CONTRATO do RESGATE DE TEMAS (N23): o alicerce do "quem usou um
// tema fica com ele pra sempre". Fala HTTP de verdade com o Worker sobre um D1 efêmero.
// O que se prova:
//   1. Cadastro semeia o claim do tema inicial ('tinta', 2026-09-03); a resposta traz theme_claims.
//   2. Aplicar o tema livre (PATCH /me) cria o claim durável.
//   3. Idempotência: reaplicar NÃO duplica (INSERT OR IGNORE na UNIQUE(user_id, theme)).
//   4. PATCH que não mexe no tema (só currency) não inventa claim.
//   5. Retroativo: GET /me semeia o claim do tema ATUAL de quem ainda não tinha (deploy do alicerce).
//   6. Escopo por user_id (CONTRACTS §9): o claim de um não vaza pro outro.
//   7. Cascade: apagar a conta zera os claims dela — e não encosta na de ninguém.
//
// 2026-09-03 · O QUE MUDOU AQUI, e por quê. Este arquivo usava nomes de tema INVENTADOS
// ("ametista", "carvao") — o que passava despercebido porque o PATCH /me aceitava qualquer string.
// Com tema pago existindo, a rota passou a validar, e esses nomes viraram 422. Trocados por temas
// LIVRES de verdade. Desde 2026-09-22 só Tinta é livre; Linho (`neutro`) passou ao catálogo
// Premium com direito adquirido pela migration 0076. O regime dos temas PAGOS — quem pode, quem tem direito
// adquirido, e por que assinar não vira claim — mora em tests/temasPremium.test.ts.
//
// NOTA rate-limit: /auth/register é limitado a 5/60s por IP (todo teste cai em `register:local`).
// Por isso só os casos que provam o CADASTRO usam a rota real; os demais usam createUser (insert
// direto) + UPDATE do tema no banco, e forçam a semeadura pelo caminho real (GET/PATCH /me).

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

/** Registra pela rota real (nasce com theme='tinta') e devolve uma sessão viva. */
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

/** Conta crua (sem cadastro): força um tema direto no banco, sem semear claim ainda. */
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

describe("CONTRATO · N23 resgate de temas", () => {
  it("cadastro já semeia o tema inicial e a resposta traz theme_claims", async () => {
    const { userId, register } = await registerAndSession("nasce@ex.com", "corrente-azul-9", "Nasce");
    expect(register.json.user.theme).toBe("tinta");
    expect(register.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(userId)).toEqual(["tinta"]);
  });

  it("aplicar o tema livre (PATCH /me) cria o claim durável", async () => {
    const u = await userWithTheme("Troca", "base-dark");
    const patch = await h.request(u.token, "PATCH", "/api/auth/me", { theme: "tinta" });
    expect(patch.status).toBe(200);
    expect(patch.json.user.theme).toBe("tinta");
    expect(patch.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(u.id)).toEqual(["tinta"]);
  });

  it("é idempotente: reaplicar o tema livre não duplica claim", async () => {
    const u = await userWithTheme("Idem", "tinta");
    // GET /me semeia o tema atual ('tinta') pelo caminho real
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

  it("PATCH sem tocar no tema (só currency) não inventa claim", async () => {
    const u = await userWithTheme("Moeda", "tinta");
    await h.request(u.token, "GET", "/api/auth/me"); // semeia 'tinta'
    const r = await h.request(u.token, "PATCH", "/api/auth/me", { currency: "USD" });
    expect(r.status).toBe(200);
    expect(r.json.user.currency).toBe("USD");
    expect(await claimRows(u.id)).toEqual(["tinta"]); // segue só o atual
  });

  it("retroativo: GET /me semeia o claim do tema atual de quem ainda não tinha", async () => {
    const u = await userWithTheme("Legado", "tinta");
    expect(await claimRows(u.id)).toEqual([]); // nada destravado ainda

    const me = await h.request(u.token, "GET", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(u.id)).toEqual(["tinta"]); // semeado na leitura
  });

  // 2026-09-03: o outro lado da mesma moeda. O auto-cura acima é o que dava direito adquirido a
  // quem já usava um tema — e ele NÃO pode mais valer pra tema pago, senão bastaria estar num
  // tema Premium (com o plano de pé) e abrir o app pra sair com ele de graça pra sempre. Quem
  // congela o direito de Jade/Ametista é migrations/0049, uma vez só, de forma auditável.
  it("o auto-cura NÃO semeia tema Premium — nem pra quem está usando um", async () => {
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

  it("escopo por user_id: o claim de um não vaza pro outro (§9)", async () => {
    const a = await userWithTheme("A", "tinta");
    const b = await userWithTheme("B", "tinta");

    await h.request(a.token, "GET", "/api/auth/me");

    expect(await claimRows(a.id)).toEqual(["tinta"]);
    expect(await claimRows(b.id)).toEqual([]);

    const meB = await h.request(b.token, "GET", "/api/auth/me");
    expect(meB.json.user.theme_claims).toEqual(["tinta"]);
    expect(await claimRows(a.id)).toEqual(["tinta"]);
  });

  it("cascade: apagar a conta zera os claims dela e não encosta na de ninguém", async () => {
    const a = await userWithTheme("Del", "tinta");
    const b = await userWithTheme("Fica", "tinta");
    await h.request(a.token, "GET", "/api/auth/me");
    await h.request(b.token, "GET", "/api/auth/me");

    expect((await claimRows(a.id)).length).toBeGreaterThan(0);

    // conta de teste sem identidade de senha (createUser) → re-auth é pulada, mas a rota exige
    // corpo JSON (zValidator); manda {} vazio.
    const del = await h.request(a.token, "DELETE", "/api/auth/me", {});
    expect(del.status).toBe(200);

    expect(await claimRows(a.id)).toEqual([]); // A: claims zerados
    expect(await claimRows(b.id)).toEqual(["tinta"]); // B: intacto
  });
});

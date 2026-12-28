// tests/account.test.ts — CONTRATO de gestão de conta (Bloco C14): troca de senha e apagar conta.
//
// Fala HTTP de verdade com o Worker sobre um D1 efêmero (tests/helpers/worker.ts): register/login,
// PBKDF2 real e o DELETE cascade escopado por user_id (CONTRACTS §9). O que se prova:
//   1. Trocar a senha logado confere a atual e a nova passa a valer no login (a antiga cai).
//   2. Apagar a conta ZERA todas as tabelas do usuário — e NÃO encosta na conta de ninguém mais
//      (nem apaga item que outro dono tem, mesmo que este usuário o tenha criado: created_by → NULL).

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

/** Registra pela rota real (cria users + auth_identities + categorias) e devolve uma sessão viva.
 *  O cookie do register não volta pelo harness, então gravamos uma sessão à parte (multi-sessão ok). */
async function registerAndSession(email: string, password: string, name: string) {
  const res = await h.request(null, "POST", "/api/auth/register", {
    email,
    password,
    display_name: name,
    locale: "pt",
  });
  expect(res.status).toBe(201);
  // o cadastro nasce pendente (código por e-mail); o gate tem sentinela própria em
  // tests/emailVerificado.test.ts — aqui ele é só o degrau até a conta poder entrar.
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

// Semeia UMA linha em cada tabela escopada por user_id que o DELETE precisa varrer.
async function seedAll(userId: string, sourceId: string) {
  const uuid = () => randomUUID();
  await h.db.batch([
    // categories entrava de graça pelas pastas padrão do cadastro; elas saíram em 2026-09-02
    // (tests/seed.test.ts), e a tabela precisa continuar coberta pela varredura do DELETE.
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

describe("CONTRATO · troca de senha logado", () => {
  it("confere a atual, aceita a nova, e a nova passa a valer (a antiga deixa de entrar)", async () => {
    const { token, userId } = await registerAndSession("ana@ex.com", "corrente-azul-9", "Ana");
    // Este contrato testa senha; o login atual exige uma conta já verificada.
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

describe("CONTRATO · apagar conta é escopado por user_id (§9)", () => {
  it("zera TODAS as tabelas do usuário e não encosta na conta de ninguém mais", async () => {
    const a = await registerAndSession("dono@ex.com", "corrente-azul-9", "Dono");
    const b = await registerAndSession("outro@ex.com", "corrente-azul-9", "Outro");

    // cada um cria uma fonte 'list' pela rota real
    const srcA = (await h.request(a.token, "POST", "/api/sources", { type: "list", title: "A" })).json.source
      .id as string;
    const srcB = (await h.request(b.token, "POST", "/api/sources", { type: "list", title: "B" })).json.source
      .id as string;

    await seedAll(a.userId, srcA);
    await seedAll(b.userId, srcB);

    // A é membro da fonte de B e criou lá um item (autoria de A numa fonte de OUTRO dono).
    await h.db
      .prepare("INSERT INTO source_members (source_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(srcB, a.userId)
      .run();
    const itemAonB = randomUUID();
    await h.db
      .prepare("INSERT INTO source_items (id, source_id, user_id, title, created_by) VALUES (?1,?2,?3,'de A',?4)")
      .bind(itemAonB, srcB, b.userId, a.userId)
      .run();
    // B é membro da fonte de A (membership deve sumir junto com a fonte de A).
    await h.db
      .prepare("INSERT INTO source_members (source_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(srcA, b.userId)
      .run();

    // sanidade: antes de apagar, A tem linhas em toda tabela escopada.
    for (const tbl of SCOPED_TABLES) expect(await count(tbl, a.userId)).toBeGreaterThan(0);
    // Restos sem FK para users: o log de versões do sync (owner_id) e o orçamento do Assistente,
    // que guarda a conta dentro do nome do recurso.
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

    // re-auth: senha ERRADA não apaga (apagar é irreversível; um cookie roubado não basta)
    const wrongDel = await h.request(a.token, "DELETE", "/api/auth/me", { current_password: "senha-errada-9" });
    expect(wrongDel.status).toBe(401);
    for (const tbl of SCOPED_TABLES) expect(await count(tbl, a.userId)).toBeGreaterThan(0); // nada apagado

    // apaga a conta de A pela rota real (senha correta)
    const del = await h.request(a.token, "DELETE", "/api/auth/me", { current_password: "corrente-azul-9" });
    expect(del.status).toBe(200);
    expect(del.json).toEqual({ ok: true }); // Existing clients keep the exact response contract.

    // A: TUDO zerado, em toda tabela escopada por user_id.
    for (const tbl of SCOPED_TABLES) expect(await count(tbl, a.userId)).toBe(0);
    expect(await leftovers(), "versões de sync e orçamento do Assistente da conta apagada").toBe(0);

    // A: a sessão morreu → /me responde 401.
    const me = await h.request(a.token, "GET", "/api/auth/me");
    expect(me.status).toBe(401);

    // B: intacto — conta, categorias, sua fonte e as linhas semeadas seguem lá.
    expect(await count("users", b.userId)).toBe(1);
    expect(await count("categories", b.userId)).toBeGreaterThan(0);
    expect(await count("sources", b.userId)).toBe(1);
    const bSources = await h.request(b.token, "GET", "/api/sources");
    expect(bSources.status).toBe(200);
    expect(bSources.json.sources.some((s: { id: string }) => s.id === srcB)).toBe(true);

    // O item que A criou na fonte de B NÃO some (é do dono B); só a AUTORIA vira NULL.
    const survivor = await h.db
      .prepare("SELECT user_id, created_by FROM source_items WHERE id = ?1")
      .bind(itemAonB)
      .first<{ user_id: string; created_by: string | null }>();
    expect(survivor).not.toBeNull();
    expect(survivor!.user_id).toBe(b.userId);
    expect(survivor!.created_by).toBeNull();

    // A membership de B na fonte (apagada) de A também sumiu.
    const orphanMembership = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1")
      .bind(srcA)
      .first<{ n: number }>();
    expect(orphanMembership?.n ?? 0).toBe(0);
  });
});

describe("CONTRATO · identidade esperada na exclusão e saída", () => {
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

describe("CONTRATO · sair dos outros aparelhos", () => {
  it("encerra só as outras sessões da própria conta; esta e as de outra conta continuam", async () => {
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

// tests/accountProgress.test.ts — o fim do onboarding e as dicas dispensadas moram na CONTA.
//
// O bug que isto trava: os dois marcos viviam só no localStorage. Num navegador novo, uma conta
// antiga via de novo a introdução e todas as dicas de "primeira visita". Agora /me devolve
// onboarded_at e hints_seen, e POST /auth/progress grava os dois, escopado pela sessão.

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

const account = async (name: string) => {
  const user = await h.createUser(name);
  return { userId: user.id, token: user.token };
};

type Me = { user: { id: string; onboarded_at: string | null; hints_seen: string[] } };

describe("CONTRATO · progresso de primeiro uso fica na conta", () => {
  it("conta nova nasce sem onboarding concluído e sem dicas vistas", async () => {
    const a = await account("progresso-nova@example.com");
    const me = (await h.request(a.token, "GET", "/api/auth/me")).json as Me;
    expect(me.user.onboarded_at).toBeNull();
    expect(me.user.hints_seen).toEqual([]);
  });

  it("concluir o onboarding grava a data uma vez e /me passa a devolvê-la", async () => {
    const a = await account("progresso-fim@example.com");
    const first = await h.request(a.token, "POST", "/api/auth/progress", { onboarded: true });
    expect(first.status).toBe(200);
    const done = (first.json as Me).user.onboarded_at;
    expect(typeof done).toBe("string");
    await h.db.prepare("UPDATE users SET onboarded_at = '2026-01-01 00:00:00' WHERE id = ?1").bind(a.userId).run();
    const again = (await h.request(a.token, "POST", "/api/auth/progress", { onboarded: true })).json as Me;
    expect(again.user.onboarded_at).toBe("2026-01-01 00:00:00");
    const me = (await h.request(a.token, "GET", "/api/auth/me")).json as Me;
    expect(me.user.onboarded_at).toBe("2026-01-01 00:00:00");
  });

  it("dicas dispensadas acumulam sem repetir e recusam chave inválida", async () => {
    const a = await account("progresso-dicas@example.com");
    await h.request(a.token, "POST", "/api/auth/progress", { hint_seen: "today" });
    await h.request(a.token, "POST", "/api/auth/progress", { hint_seen: "calendar" });
    const last = (await h.request(a.token, "POST", "/api/auth/progress", { hint_seen: "today" })).json as Me;
    expect(last.user.hints_seen).toEqual(["today", "calendar"]);
    expect((await h.request(a.token, "POST", "/api/auth/progress", { hint_seen: "<script>" })).status).toBe(400);
    expect((await h.request(a.token, "POST", "/api/auth/progress", {})).status).toBe(400);
    expect((await h.request(a.token, "POST", "/api/auth/progress", { onboarded: false })).status).toBe(400);
  });

  it("exige sessão e só altera a própria conta", async () => {
    expect((await h.request(null, "POST", "/api/auth/progress", { onboarded: true })).status).toBe(401);
    const a = await account("progresso-a@example.com");
    const b = await account("progresso-b@example.com");
    await h.request(a.token, "POST", "/api/auth/progress", { onboarded: true, hint_seen: "now" });
    const other = (await h.request(b.token, "GET", "/api/auth/me")).json as Me;
    expect(other.user.onboarded_at).toBeNull();
    expect(other.user.hints_seen).toEqual([]);
  });

  it("a migration marca contas existentes e preserva só a introdução de conta recente e vazia", async () => {
    const old = await account("progresso-antiga@example.com");
    const withContent = await account("progresso-conteudo@example.com");
    const fresh = await account("progresso-recente@example.com");
    await h.db.batch([
      h.db
        .prepare(
          "UPDATE users SET created_at = datetime('now', '-30 days'), onboarded_at = NULL, hints_seen = '[]' WHERE id = ?1",
        )
        .bind(old.userId),
      h.db
        .prepare("UPDATE users SET onboarded_at = NULL, hints_seen = '[]' WHERE id IN (?1, ?2)")
        .bind(withContent.userId, fresh.userId),
      h.db
        .prepare("INSERT INTO note_pages (id, user_id, kind, title, body) VALUES (?1, ?2, 'page', 'n', '')")
        .bind(randomUUID(), withContent.userId),
    ]);
    const sql = readFileSync("migrations/0085_account_progress.sql", "utf8");
    await h.db.exec(sql.slice(sql.indexOf("UPDATE users")).replace(/\s*\n\s*/g, " "));
    const row = (id: string) =>
      h.db
        .prepare("SELECT onboarded_at, hints_seen FROM users WHERE id = ?1")
        .bind(id)
        .first<{ onboarded_at: string | null; hints_seen: string }>();
    expect((await row(old.userId))?.onboarded_at).not.toBeNull();
    expect(JSON.parse((await row(old.userId))!.hints_seen)).toEqual(["today", "calendar", "now"]);
    expect((await row(withContent.userId))?.onboarded_at).not.toBeNull();
    expect((await row(fresh.userId))?.onboarded_at).toBeNull();
  });
});

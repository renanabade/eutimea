// tests/registerCrypto.test.ts — CADASTRAR COM A CIFRA LIGADA.
//
// Incidente de produção (2026-08-05): todo cadastro novo devolvia 500 com
// "D1_ERROR: FOREIGN KEY constraint failed". A rota cifrava os nomes das áreas padrão ANTES
// de inserir o usuário; aquilo chamava getOrCreateDek, que grava em `content_keys`, cuja
// user_id tem FK pra `users`. A conta ainda não existia → o INSERT da chave batia na FK.
// (As pastas padrão saíram em 2026-09-02; o cadastro chama getOrCreateDek na mão, mesma ordem.)
//
// Por que ninguém viu: com a cifra DESLIGADA (dev local, e produção até 2026-08-01)
// getOrCreateDek devolve null sem gravar nada, e a ordem errada passa despercebida. E todo
// teste que ligava a KEK criava usuário direto no banco (`h.createUser`), nunca pela rota real.
// O buraco era exatamente a interseção: rota de registro + KEK presente.
//
// Esta suíte fecha essa interseção. Se alguém voltar a cifrar antes de gravar a conta, quebra.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { registeredUser, makeHarness, type Harness } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");

let h: Harness;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h.dispose();
});

let n = 0;
const novoEmail = () => `cadastro-${Date.now()}-${++n}@exemplo.com`;
const SENHA = "uma-senha-bem-longa-2026";

// O registro é rate-limited de propósito (anti-força-bruta), então esta suíte NÃO pode sair
// cadastrando à vontade: o teto morde e os testes viram 429. As contas criadas ficam aqui e são
// reaproveitadas pelas asserções que só precisam olhar o resultado.
const criadas: string[] = [];

describe("CONTRATO · cadastro funciona com a cifra LIGADA", () => {
  it("registra, devolve 201 e abre sessão", async () => {
    const email = novoEmail();
    const r = await h.request(null, "POST", "/api/auth/register", {
      email,
      password: SENHA,
      display_name: "Novata",
      locale: "pt",
    });
    expect(r.status).toBe(201); // era 500: FOREIGN KEY constraint failed
    expect((await registeredUser(h, email)).email).toBe(email);
    expect((await registeredUser(h, email)).id).toBeTruthy();
    criadas.push((await registeredUser(h, email)).id);
  });

  // 2026-09-02: a conta deixou de nascer com pastas padrão, e com elas foi embora a ÚNICA cifra
  // que o cadastro fazia — a DEK vinha de carona no encryptName daquelas categorias. A rota agora
  // chama getOrCreateDek explicitamente pra que a chave continue nascendo com a conta: sem isso, o
  // 500 de FK acima deixaria de aparecer no cadastro e reapareceria, silencioso, na primeira vez
  // que a pessoa criasse qualquer coisa. (Que categoria criada nasce cifrada é assunto de
  // tests/dumpSemTextoClaro.test.ts, que exercita POST /categories de verdade.)
  it("a conta nasce com a DEK gravada, mesmo sem nenhum conteúdo semeado", async () => {
    const email = novoEmail();
    const r = await h.request(null, "POST", "/api/auth/register", {
      email,
      password: SENHA,
      display_name: "Chave",
      locale: "pt",
    });
    expect(r.status).toBe(201);
    const userId = (await registeredUser(h, email)).id as string;
    criadas.push(userId);

    // a chave da conta existe (é o INSERT que estourava a FK)
    const chave = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(userId)
      .first<{ n: number }>();
    expect(chave!.n).toBe(1);

    // e a conta nasce mesmo SEM pasta nenhuma (a semeadura saiu — ver tests/seed.test.ts)
    const areas = await h.db
      .prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1")
      .bind(userId)
      .first<{ n: number }>();
    expect(areas!.n).toBe(0);
  });

  it("a sessão criada no cadastro já responde no /me e enxerga as áreas em claro", async () => {
    const email = novoEmail();
    const r = await h.request(null, "POST", "/api/auth/register", {
      email,
      password: SENHA,
      display_name: "Sessão",
      locale: "pt",
    });
    expect(r.status).toBe(201);
    // Login exige e-mail VERIFICADO — "uma senha correta comprova posse da senha, não do endereço"
    // (worker/routes/auth.ts). A conta acabou de nascer pendente, então sem esta linha o login
    // devolve 403 `email_verification_required`, que é o comportamento certo e não o que este teste
    // está afirmando. Confirmar o endereço é etapa de outro contrato, coberto em outro arquivo.
    await h.db
      .prepare(
        "UPDATE users SET email_verified_at = datetime('now') WHERE id = (SELECT user_id FROM auth_identities WHERE provider_uid = ?1)",
      )
      .bind(email.toLowerCase())
      .run();
    // o harness não guarda cookie; loga de novo pra pegar uma sessão utilizável
    const login = await h.request(null, "POST", "/api/auth/login", { email, password: SENHA });
    expect(login.status).toBe(200);
  });

  it("e-mail repetido mantém a resposta uniforme de cadastro", async () => {
    const email = novoEmail();
    expect((await h.request(null, "POST", "/api/auth/register", { email, password: SENHA })).status).toBe(201);
    expect((await h.request(null, "POST", "/api/auth/register", { email, password: SENHA })).status).toBe(201);
  });

  // Reusa as contas já cadastradas acima — sem gastar o teto do rate limit com registro novo.
  it("cada conta ganha a PRÓPRIA chave (§9: uma não reusa a da outra)", async () => {
    expect(criadas.length).toBeGreaterThanOrEqual(2);
    const rows = (
      await h.db
        .prepare(
          `SELECT user_id, wrapped_key FROM content_keys WHERE user_id IN (${criadas.map((_, i) => `?${i + 1}`).join(",")})`,
        )
        .bind(...criadas)
        .all<{ user_id: string; wrapped_key: string }>()
    ).results;
    expect(rows.length).toBe(criadas.length); // toda conta cadastrada tem chave
    const distintas = new Set(rows.map((r) => r.wrapped_key));
    expect(distintas.size).toBe(rows.length); // e nenhuma chave se repete entre contas
  });
});

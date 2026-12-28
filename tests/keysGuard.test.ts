// tests/keysGuard.test.ts — CONTRATO da sessão de chave (CHECKLIST_CIFRA, PR1).
//
// Prova as guardas que travam trocar-senha/reset SEM re-embrulhar a MK (falhas catastróficas
// #1 e #2 do checklist: senha nova + envelope velho = conteúdo cifrado ilegível PRA SEMPRE,
// porque é zero-knowledge — o worker não tem como recuperar nada) e as duas recusas de
// PUT /keys/scope (falha #6 — fonte compartilhada; falha #8 — conta demo). HTTP de verdade
// contra o Worker (tests/helpers/worker.ts) + a cripto REAL de src/lib/crypto (não strings
// fingindo envelope) — o round-trip prova que o envelope gravado pelo worker de fato ABRE
// com a senha/recovery code certos depois da troca.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";
import { hashPassword } from "../worker/auth/password";
import {
  generateMasterKeyBytes,
  generateRecoveryCode,
  wrapMasterKey,
  unwrapMasterKey,
  type KeyEnvelope,
} from "../src/lib/crypto";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

/** Cria user + identity 'password' + sessão DIRETO no banco (mesmo formato de secret que
 *  /auth/register produz) e devolve { userId, token }. De propósito NÃO passa pela rota real
 *  de registro: este arquivo cria várias contas por describe, e /auth/register tem rate limit
 *  (5/60s, worker/index.ts) — o Map do rate-limit é module-scope e sobrevive entre ARQUIVOS de
 *  teste no mesmo processo do vitest, então bater nele aqui também afeta outros arquivos. */
async function registerAndSession(
  email: string,
  password: string,
  name: string,
): Promise<TestUser & { userId: string }> {
  const userId = `u-${randomUUID()}`;
  const token = `sess-${randomUUID().replace(/-/g, "")}`;
  await h.db.batch([
    // e-mail JÁ VERIFICADO: login exige endereço confirmado (auth.ts — "senha correta comprova
    // posse da senha, não do endereço"). Estes testes são sobre cifra e troca de senha; sem isto o
    // login que eles usam como prova devolve 403 `email_verification_required`, que é o
    // comportamento certo e esconderia o que está sendo afirmado.
    h.db
      .prepare("INSERT INTO users (id, display_name, email_verified_at) VALUES (?1, ?2, datetime('now'))")
      .bind(userId, name),
    h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret) VALUES (?1, ?2, 'password', ?3, ?4)",
      )
      .bind(randomUUID(), userId, email.trim().toLowerCase(), await hashPassword(password)),
    h.db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
      .bind(await hashToken(token), userId, new Date(Date.now() + 86_400_000).toISOString()),
  ]);
  return { id: userId, userId, token };
}

/** Ativa a cifra pra um usuário de teste: gera MK real, embrulha por SENHA e por RECOVERY CODE,
 *  PUT /keys de verdade. Devolve os segredos crus (a MK e os bytes do recovery) pra montar
 *  envelopes novos e conferir round-trip depois. */
async function activateKeys(user: TestUser, password: string) {
  const mk = generateMasterKeyBytes();
  const { bytes: rcBytes } = generateRecoveryCode();
  const pwEnv = await wrapMasterKey(mk, { password });
  const rcEnv = await wrapMasterKey(mk, { recoveryBytes: rcBytes });
  const put = await h.request(user.token, "PUT", "/api/keys", {
    mk_wrapped_pw: JSON.stringify(pwEnv),
    mk_wrapped_rc: JSON.stringify(rcEnv),
  });
  expect(put.status).toBe(200);
  return { mk, rcBytes };
}

async function issueResetToken(userId: string): Promise<string> {
  const token = `reset-${randomUUID().replace(/-/g, "")}`;
  await h.db
    .prepare(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES (?1, ?2, 'reset', ?3, ?4, ?5)`,
    )
    .bind(randomUUID(), userId, await hashToken(token), Date.now() + 30 * 60 * 1000, Date.now())
    .run();
  return token;
}

describe("cifra · guarda de POST /auth/password (falha catastrófica #1)", () => {
  it("conta COM chave e SEM envelope no body → 422 keys_rewrap_required; a senha NÃO muda", async () => {
    const user = await registerAndSession("dona@ex.com", "corrente-azul-9", "Dona");
    await activateKeys(user, "corrente-azul-9");

    const r = await h.request(user.token, "POST", "/api/auth/password", {
      current_password: "corrente-azul-9",
      new_password: "verde-monte-7",
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("keys_rewrap_required");

    const stillOld = await h.request(null, "POST", "/api/auth/login", {
      email: "dona@ex.com",
      password: "corrente-azul-9",
    });
    expect(stillOld.status).toBe(200);
  });

  it("conta COM chave e COM envelope → 200; o envelope novo abre com a senha nova (round-trip real)", async () => {
    const user = await registerAndSession("dona2@ex.com", "corrente-azul-9", "Dona2");
    const { mk } = await activateKeys(user, "corrente-azul-9");

    const newPw = "verde-monte-7";
    const newEnv = await wrapMasterKey(mk, { password: newPw });
    const r = await h.request(user.token, "POST", "/api/auth/password", {
      current_password: "corrente-azul-9",
      new_password: newPw,
      mk_wrapped_pw: JSON.stringify(newEnv),
    });
    expect(r.status).toBe(200);

    const lido = await h.request(user.token, "GET", "/api/keys");
    const serverEnv = JSON.parse(lido.json.keys.mk_wrapped_pw as string) as KeyEnvelope;
    expect(new Uint8Array(await unwrapMasterKey(serverEnv, { password: newPw }))).toEqual(mk);

    // a senha antiga deixou de funcionar (troca aconteceu de verdade, não só o envelope)
    const oldLogin = await h.request(null, "POST", "/api/auth/login", {
      email: "dona2@ex.com",
      password: "corrente-azul-9",
    });
    expect(oldLogin.status).toBe(401);
  });

  it("conta SEM chave → passa normal, sem regressão nenhuma no fluxo antigo", async () => {
    const user = await registerAndSession("semchave@ex.com", "corrente-azul-9", "Sem Chave");
    const r = await h.request(user.token, "POST", "/api/auth/password", {
      current_password: "corrente-azul-9",
      new_password: "verde-monte-7",
    });
    expect(r.status).toBe(200);
  });
});

describe("cifra · guarda de POST /auth/reset/confirm (falha catastrófica #2)", () => {
  it("conta COM chave e SEM envelope → 422 keys_rewrap_required, e o TOKEN CONTINUA VÁLIDO", async () => {
    const user = await registerAndSession("reset1@ex.com", "corrente-azul-9", "Reset1");
    await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);

    const r = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: "verde-monte-7",
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("keys_rewrap_required");

    // a guarda roda ANTES do consumo do token: não foi queimado à toa — dá pra tentar de novo
    // assim que o cliente tiver o recovery code em mãos pra montar o envelope.
    const row = await h.db
      .prepare("SELECT used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'")
      .bind(user.userId)
      .first<{ used_at: number | null }>();
    expect(row?.used_at).toBeNull();

    const ok = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: "verde-monte-7",
      mk_wrapped_pw: JSON.stringify(await wrapMasterKey(generateMasterKeyBytes(), { password: "verde-monte-7" })),
    });
    expect(ok.status).toBe(200); // o MESMO token ainda funciona
  });

  it("conta COM chave e COM envelope → 200; MK sobrevive e o RECOVERY CODE ainda abre depois", async () => {
    const user = await registerAndSession("reset2@ex.com", "corrente-azul-9", "Reset2");
    const { mk, rcBytes } = await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);

    const newPw = "verde-monte-7";
    const newEnv = await wrapMasterKey(mk, { password: newPw });
    const r = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: newPw,
      mk_wrapped_pw: JSON.stringify(newEnv),
    });
    expect(r.status).toBe(200);

    // token consumido de verdade
    const row = await h.db
      .prepare("SELECT used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'")
      .bind(user.userId)
      .first<{ used_at: number | null }>();
    expect(row?.used_at).not.toBeNull();

    // sessões antigas caíram (comportamento pré-existente do reset — não pode regredir)
    const me = await h.request(user.token, "GET", "/api/auth/me");
    expect(me.status).toBe(401);

    // ROUND-TRIP: lendo direto do banco (não há sessão nova no harness) — a MK abre com a
    // senha NOVA pelo envelope re-embrulhado, e o recovery code (intocado) ainda abre a MESMA MK.
    const stored = await h.db
      .prepare("SELECT mk_wrapped_pw, mk_wrapped_rc FROM user_keys WHERE user_id = ?1")
      .bind(user.userId)
      .first<{ mk_wrapped_pw: string; mk_wrapped_rc: string }>();
    const pwEnv = JSON.parse(stored!.mk_wrapped_pw) as KeyEnvelope;
    const rcEnv = JSON.parse(stored!.mk_wrapped_rc) as KeyEnvelope;
    expect(new Uint8Array(await unwrapMasterKey(pwEnv, { password: newPw }))).toEqual(mk);
    expect(new Uint8Array(await unwrapMasterKey(rcEnv, { recoveryBytes: rcBytes }))).toEqual(mk);
  });

  it("conta SEM chave → passa normal, sem regressão", async () => {
    const user = await registerAndSession("resetsemchave@ex.com", "corrente-azul-9", "Reset Sem Chave");
    const resetToken = await issueResetToken(user.userId);
    const r = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: "verde-monte-7",
    });
    expect(r.status).toBe(200);
  });
});

describe("cifra · guarda de PUT /keys/scope (falhas #6 e #8)", () => {
  const envelope = (tag: string) =>
    JSON.stringify({
      v: 1,
      alg: "A256GCM",
      kdf: { name: "PBKDF2", hash: "SHA-256", iter: 600000, salt: "c2FsdA==" },
      iv: "aXYxMjM=",
      ct: `Y3Q${tag}`,
    });

  it("recusa escopo 'source:<id>' de fonte com QUALQUER membro (422 shared_not_supported)", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Membro");
    const src = (await h.request(owner.token, "POST", "/api/sources", { type: "list", title: "Casa" })).json.source
      .id as string;
    await h.db
      .prepare("INSERT INTO source_members (source_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(src, member.id)
      .run();

    const r = await h.request(owner.token, "PUT", "/api/keys/scope", {
      scope: `source:${src}`,
      wrapped_key: envelope("x"),
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("shared_not_supported");
  });

  it("aceita escopo 'source:<id>' de fonte PESSOAL (sem membros)", async () => {
    const owner = await h.createUser("Sozinho");
    const src = (await h.request(owner.token, "POST", "/api/sources", { type: "list", title: "Pessoal" })).json.source
      .id as string;
    const r = await h.request(owner.token, "PUT", "/api/keys/scope", {
      scope: `source:${src}`,
      wrapped_key: envelope("y"),
    });
    expect(r.status).toBe(200);
  });

  it("recusa conta demo (422 demo_account), mesmo pra escopo não-compartilhado ('notes')", async () => {
    const scott = await h.createUser("Scott");
    await h.db.prepare("UPDATE users SET is_demo = 1 WHERE id = ?1").bind(scott.id).run();
    const r = await h.request(scott.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("z") });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("demo_account");
  });

  it("conta normal + escopo 'notes' (sem 'source:') → passa normal, sem regressão", async () => {
    const user = await h.createUser("Ana");
    const r = await h.request(user.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("w") });
    expect(r.status).toBe(200);
  });
});

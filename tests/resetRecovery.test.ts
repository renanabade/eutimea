// tests/resetRecovery.test.ts — CONTRATO da Fatia A (CHECKLIST_CIFRA): reset de senha com
// recovery code, o caminho que destrava o bloqueio deixado pela PR1 (POST /auth/reset/confirm
// respondia 422 keys_rewrap_required pra conta com chave e a pessoa ficava presa, sem senha
// antiga nem sessão). Prova o NOVO endpoint (POST /auth/reset/keys) e o round-trip completo:
// 422 → busca o envelope pelo TOKEN (sem sessão) → abre a MK com o recovery code → reenvia o
// /confirm com o envelope novo → a MESMA MK sobrevive e a senha nova abre a conta.
//
// HTTP de verdade contra o Worker (tests/helpers/worker.ts) + a cripto REAL de src/lib/crypto —
// não strings fingindo envelope.
//
// ORÇAMENTO DE CHAMADAS: /auth/reset/keys tem rate limit 5/300s (worker/index.ts), e o Map do
// middleware é module-scope (mesmo padrão documentado em keysGuard.test.ts — sobrevive entre
// arquivos no mesmo processo do vitest). Este arquivo soma EXATAMENTE 5 chamadas ao endpoint no
// total (2 no primeiro teste, 1 em cada um dos outros três) — de propósito, pra não estourar o
// próprio teto sozinho. Rode isolado (`vitest run tests/resetRecovery.test.ts`) antes de tratar
// uma falha aqui como regressão real, mesma ressalva de param-limits.test.ts/account.test.ts.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";
import { hashPassword } from "../worker/auth/password";
import {
  generateMasterKeyBytes,
  generateRecoveryCode,
  recoveryCodeToBytes,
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

async function activateKeys(user: TestUser, password: string) {
  const mk = generateMasterKeyBytes();
  const { code, bytes: rcBytes } = generateRecoveryCode();
  const pwEnv = await wrapMasterKey(mk, { password });
  const rcEnv = await wrapMasterKey(mk, { recoveryBytes: rcBytes });
  const put = await h.request(user.token, "PUT", "/api/keys", {
    mk_wrapped_pw: JSON.stringify(pwEnv),
    mk_wrapped_rc: JSON.stringify(rcEnv),
  });
  expect(put.status).toBe(200);
  return { mk, code, rcBytes };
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

describe("cifra · reset com recovery code (Fatia A — destrava o 422 da PR1)", () => {
  it("fluxo completo + idempotência: 422 → keys (2x, mesmo envelope, token intocado) → recovery code abre a MESMA MK → confirm 200 → senha nova funciona", async () => {
    const user = await registerAndSession("recupera@ex.com", "corrente-azul-9", "Recupera");
    const { mk, code } = await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);
    const newPassword = "verde-monte-7";

    // 1) como hoje: senha nova sozinha → 422, sem envelope, token NÃO consumido (já coberto em
    // keysGuard.test.ts; repetido aqui só o suficiente pra encadear o cenário completo)
    const first = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: newPassword,
    });
    expect(first.status).toBe(422);
    expect(first.json.error).toBe("keys_rewrap_required");

    // 2) a página revela o campo — busca o envelope pelo TOKEN (sem sessão). Chamado 2x seguidas
    // pra provar que NÃO CONSOME (o mesmo blob volta as duas vezes) sem gastar chamadas extras.
    const call1 = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken });
    const call2 = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken });
    expect(call1.status).toBe(200);
    expect(call2.status).toBe(200);
    expect(call1.json.mk_wrapped_rc).toBe(call2.json.mk_wrapped_rc);

    const row = await h.db
      .prepare("SELECT used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'")
      .bind(user.userId)
      .first<{ used_at: number | null }>();
    expect(row?.used_at).toBeNull(); // ainda vivo — só /confirm consome

    // 3) abre a MK com o recovery code e re-embrulha com a senha nova
    const envelope = JSON.parse(call2.json.mk_wrapped_rc as string) as KeyEnvelope;
    const recoveredMk = await unwrapMasterKey(envelope, { recoveryBytes: recoveryCodeToBytes(code) });
    expect(new Uint8Array(recoveredMk)).toEqual(mk); // é a MESMA MK, só reaberta
    const newEnvelope = await wrapMasterKey(recoveredMk, { password: newPassword });

    // 4) reenvia o MESMO token com o envelope novo → 200
    const ok = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: newPassword,
      mk_wrapped_pw: JSON.stringify(newEnvelope),
    });
    expect(ok.status).toBe(200);

    // 5) a senha nova abre a conta; a antiga não
    const loginNew = await h.request(null, "POST", "/api/auth/login", {
      email: "recupera@ex.com",
      password: newPassword,
    });
    expect(loginNew.status).toBe(200);
    const loginOld = await h.request(null, "POST", "/api/auth/login", {
      email: "recupera@ex.com",
      password: "corrente-azul-9",
    });
    expect(loginOld.status).toBe(401);

    // 6) round-trip real: o envelope GRAVADO no servidor abre com a senha nova pra MESMA MK
    const stored = await h.db
      .prepare("SELECT mk_wrapped_pw FROM user_keys WHERE user_id = ?1")
      .bind(user.userId)
      .first<{ mk_wrapped_pw: string }>();
    const serverEnv = JSON.parse(stored!.mk_wrapped_pw) as KeyEnvelope;
    expect(new Uint8Array(await unwrapMasterKey(serverEnv, { password: newPassword }))).toEqual(mk);
  });

  it("código de recuperação ERRADO: unwrap falha nomeado (EutCryptoError); o MESMO envelope, com o código certo, ainda abre a MK depois", async () => {
    const user = await registerAndSession("codeerrado@ex.com", "corrente-azul-9", "Código Errado");
    const { mk, code } = await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);

    const got = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken }); // única chamada deste teste
    expect(got.status).toBe(200);
    const envelope = JSON.parse(got.json.mk_wrapped_rc as string) as KeyEnvelope;

    // código Crockford válido na FORMA, mas não é o código certo — a autenticação do GCM falha
    await expect(
      unwrapMasterKey(envelope, { recoveryBytes: recoveryCodeToBytes("0000-0000-0000-0000-0000-0000") }),
    ).rejects.toMatchObject({ name: "EutCryptoError" });

    // o campo "continua lá": o MESMO envelope (já em mãos, sem nova chamada) abre com o código certo
    const mkOk = await unwrapMasterKey(envelope, { recoveryBytes: recoveryCodeToBytes(code) });
    expect(new Uint8Array(mkOk)).toEqual(mk);
  });

  it("token inexistente/expirado/usado → 422 invalid_token (mesmo erro genérico do /confirm)", async () => {
    const bogus = await h.request(null, "POST", "/api/auth/reset/keys", { token: "nao-existe-nunca-existiu" }); // única chamada
    expect(bogus.status).toBe(422);
    expect(bogus.json.error).toBe("invalid_token");
  });

  it("conta sem chave (sem user_keys) → 422 no_keys, mesmo com token válido", async () => {
    const user = await registerAndSession("semchave2@ex.com", "corrente-azul-9", "Sem Chave 2");
    const resetToken = await issueResetToken(user.userId);
    const r = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken }); // única chamada
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("no_keys");
  });
});

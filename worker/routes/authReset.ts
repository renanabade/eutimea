// worker/routes/authReset.ts — reset de senha por e-mail (montado em /api/auth/reset).
//
// Dois passos, ambos públicos (quem esqueceu a senha não tem sessão) e sob rate limit:
//   request → token opaco de 30min por e-mail; o D1 só guarda o SHA-256 (auth_tokens).
//   confirm → troca o secret da identity, marca o token usado e DERRUBA todas as sessões.
//
// ANTI-ENUMERAÇÃO (mesmo espírito do DUMMY do login): o request responde SEMPRE
// 200 {ok:true}, exista o e-mail ou não — e o trabalho variável (token + e-mail) roda
// via waitUntil, DEPOIS da resposta, pra latência não entregar quem tem conta.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { resetRequestSchema, resetConfirmSchema, resetKeysSchema } from "../../shared/schemas";
import type { AppBindings, Env } from "../env";
import { hashPassword } from "../auth/password";
import { hashToken } from "../auth/session";
import { sendEmail, resetEmail, resetCodeEmail } from "../lib/email";
import { resetCodeKeysSchema, resetCodeConfirmSchema } from "../../shared/schemas";
import { accountLockKey, afterResponse, hashAuthCode, issueAuthCode, recordAttempt } from "../auth/codes";
import { startSession } from "../auth/session";
import type { Context } from "hono";

export const authResetRoutes = new Hono<AppBindings>();

const TOKEN_TTL_MS = 30 * 60 * 1000; // 30min: bastante pra abrir o e-mail, curto pra vazar
const RESEND_COOLDOWN_MS = 2 * 60 * 1000;

/** Gera token + persiste o hash + envia o link. Roda FORA do ciclo da resposta (waitUntil). */
async function issueResetToken(env: Env, userId: string, email: string, locale?: string | null): Promise<void> {
  // token opaco no mesmo formato da sessão (session.ts): 2×randomUUID, imprevisível.
  const now = Date.now();
  // Um link por conta a cada RESEND_COOLDOWN_MS, venha o pedido de quantos IPs vier: sem isso, a
  // rota pública vira canhão de e-mail contra a caixa de alguém. A resposta da rota não muda.
  const recent = await env.DB.prepare(
    "SELECT 1 FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset' AND created_at > ?2",
  )
    .bind(userId, now - RESEND_COOLDOWN_MS)
    .first();
  if (recent) return;
  const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");

  await env.DB.batch([
    // um pedido novo invalida os anteriores: só o ÚLTIMO link enviado funciona.
    env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'").bind(userId),
    env.DB.prepare(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES (?1, ?2, 'reset', ?3, ?4, ?5)`,
    ).bind(crypto.randomUUID(), userId, await hashToken(token), now + TOKEN_TTL_MS, now),
  ]);

  const base = env.APP_URL ?? "http://localhost:8787";
  const link = `${base}/reset-password#token=${token}`;
  // Assunto e corpo no idioma do usuário (users.locale); fallback pt embutido no template.
  await sendEmail(env, {
    to: email,
    ...resetEmail(link, locale),
  });
}

// POST /request {email} — resposta uniforme SEMPRE (anti-enumeração).
authResetRoutes.post("/request", zValidator("json", resetRequestSchema), async (c) => {
  const { email } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();

  // JOIN users no MESMO SELECT pra trazer o locale junto (nenhuma query extra): o e-mail sai
  // no idioma do usuário. A query roda exista a conta ou não, então não muda o timing (anti-enum).
  const ident = await c.env.DB.prepare(
    `SELECT ai.user_id, u.locale
     FROM auth_identities ai
     JOIN users u ON u.id = ai.user_id
     WHERE ai.provider = 'password' AND ai.provider_uid = ?1`,
  )
    .bind(normEmail)
    .first<{ user_id: string; locale: string }>();

  if (ident) {
    // waitUntil: o isolate segue vivo pra terminar o trabalho depois do 200 — a resposta
    // sai no mesmo tempo com ou sem conta. Falha de e-mail fica no log, nunca no cliente.
    c.executionCtx.waitUntil(issueResetToken(c.env, ident.user_id, normEmail, ident.locale));
  }

  return c.json({ ok: true });
});

// POST /keys {token} — Fatia A (CHECKLIST_CIFRA): o passo entre o 422 keys_rewrap_required e o
// reenvio do /confirm. A pessoa não tem sessão neste fluxo (esqueceu a senha) — o TOKEN do link,
// ainda vivo, é a credencial. Devolve SÓ o envelope mk_wrapped_rc: um blob inútil sem o recovery
// code em mãos (o worker nunca vê a MK em claro). NÃO consome o token — quem consome é /confirm,
// no fim do fluxo; pedir o envelope aqui não pode gastar a única tentativa da pessoa.
authResetRoutes.post("/keys", zValidator("json", resetKeysSchema), async (c) => {
  const { token } = c.req.valid("json");

  const row = await c.env.DB.prepare(
    "SELECT user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ?1 AND purpose = 'reset'",
  )
    .bind(await hashToken(token))
    .first<{ user_id: string; expires_at: number; used_at: number | null }>();
  // Mesmo erro genérico do /confirm (inexistente/expirado/usado) — não ajuda tatear tokens.
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    return c.json({ error: "invalid_token" }, 422);
  }

  const keys = await c.env.DB.prepare("SELECT mk_wrapped_rc FROM user_keys WHERE user_id = ?1")
    .bind(row.user_id)
    .first<{ mk_wrapped_rc: string }>();
  // Só chega aqui vindo de um 422 keys_rewrap_required (a conta TEM chave) — mas se por alguma
  // corrida a conta não tiver mais `user_keys`, erro nomeado em vez de mk_wrapped_rc undefined.
  if (!keys) return c.json({ error: "no_keys" }, 422);

  return c.json({ mk_wrapped_rc: keys.mk_wrapped_rc });
});

// POST /confirm {token, password} — valida hash + expiração + não-usado e troca a senha.
//
// Cifra em repouso (CHECKLIST_CIFRA PR1, falha catastrófica #2 — mesmo risco do troca-de-senha
// logado): aqui a pessoa não tem a senha antiga (é o fluxo "esqueci"), então o CLIENTE destranca
// a MK velha com o RECOVERY CODE e manda o envelope novo (embrulhado pela senha nova) junto. A
// guarda abaixo roda ANTES do consumo do token — de propósito: se a conta tem chave e o envelope
// não veio, o token continua VÁLIDO (não é queimado à toa) e a pessoa pode tentar de novo assim
// que tiver o recovery code em mãos, sem precisar pedir outro e-mail.
authResetRoutes.post("/confirm", zValidator("json", resetConfirmSchema), async (c) => {
  const { token, password, mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");

  const row = await c.env.DB.prepare(
    "SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ?1 AND purpose = 'reset'",
  )
    .bind(await hashToken(token))
    .first<{ id: string; user_id: string; expires_at: number; used_at: number | null }>();

  // Um único erro genérico pros três casos (inexistente/expirado/usado): detalhar não
  // ajuda o dono do link e ajuda quem está tateando tokens.
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    return c.json({ error: "invalid_token" }, 422);
  }

  const hasKeys = await c.env.DB.prepare("SELECT 1 FROM user_keys WHERE user_id = ?1").bind(row.user_id).first();
  if (hasKeys && !mk_wrapped_pw) {
    return c.json({ error: "keys_rewrap_required" }, 422);
  }

  // CONSUMO ATÔMICO (anti-TOCTOU): duas confirmações simultâneas com o mesmo token
  // passariam ambas na checagem acima — o UPDATE condicional garante UM vencedor;
  // o perdedor vê changes=0 e recebe o mesmo invalid_token.
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) {
    return c.json({ error: "invalid_token" }, 422);
  }

  const secret = await hashPassword(password);
  const batch = [
    c.env.DB.prepare("UPDATE auth_identities SET secret = ?1 WHERE user_id = ?2 AND provider = 'password'").bind(
      secret,
      row.user_id,
    ),
    // senha trocada = possível conta comprometida → TODA sessão antiga cai; quem tem a
    // senha nova entra de novo. (Inclui a de quem trocou — login em seguida é esperado.)
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(row.user_id),
  ];
  // Mesma atomicidade do troca-de-senha logado: senha nova e envelope novo no MESMO batch.
  if (mk_wrapped_pw) {
    if (mk_wrapped_rc) {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, mk_wrapped_rc = ?2, updated_at = datetime('now') WHERE user_id = ?3",
        ).bind(mk_wrapped_pw, mk_wrapped_rc, row.user_id),
      );
    } else {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, updated_at = datetime('now') WHERE user_id = ?2",
        ).bind(mk_wrapped_pw, row.user_id),
      );
    }
  }
  await c.env.DB.batch(batch);

  return c.json({ ok: true });
});

// --- RESET POR CÓDIGO (app, #82) -------------------------------------------------------------
// No app o link vira um código de seis dígitos, com o mesmo valor de validade e reenvio do
// cadastro (shared/authCodes.ts). As rotas por link acima continuam iguais para a web.
//
// O código só vale junto do e-mail: a busca é sempre por conta + finalidade + hash, e os palpites
// são contados por e-mail ANTES de comparar (o mesmo padrão do /verify/signup/confirm). Por isso
// não reaproveita o purpose 'reset', cujas rotas procuram pelo hash sozinho.
//
// Conta só Google/Apple (inclusive quem entrava com Apple no Android): o código prova a posse do
// e-mail que o provedor confirmou, a mesma garantia do reset por link, e o /code/confirm cria a
// identidade de senha. A partir daí a pessoa entra também com e-mail e senha.

const RESET_CODE_GUESSES = 5;
const RESET_CODE_WINDOW_MS = 15 * 60 * 1000;

type ResetAccount = { user_id: string; locale: string | null; has_password: number };

/** A conta deste e-mail: a identidade de senha primeiro; senão a de Google/Apple com o e-mail. */
function findResetAccount(db: Env["DB"], email: string) {
  return db
    .prepare(
      `SELECT ai.user_id, u.locale,
            EXISTS(SELECT 1 FROM auth_identities p WHERE p.user_id = ai.user_id AND p.provider = 'password') AS has_password
     FROM auth_identities ai JOIN users u ON u.id = ai.user_id
     WHERE LOWER(COALESCE(ai.email, ai.provider_uid)) = ?1
     ORDER BY CASE ai.provider WHEN 'password' THEN 0 ELSE 1 END
     LIMIT 1`,
    )
    .bind(email)
    .first<ResetAccount>();
}

type CheckedCode =
  | { ok: true; account: ResetAccount; tokenId: string; riskKey: string }
  | { ok: false; error: "invalid_code" | "rate_limited"; status: 422 | 429 };

async function checkResetCode(env: Env, email: string, code: string): Promise<CheckedCode> {
  const now = Date.now();
  const riskKey = await hashToken(`reset-code\n${email}`);
  const attempt = await recordAttempt(env.DB, riskKey, now, RESET_CODE_WINDOW_MS);
  const account = await findResetAccount(env.DB, email);
  const burn = async () => {
    if (account)
      await env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset_code'")
        .bind(account.user_id)
        .run();
  };
  if (attempt > RESET_CODE_GUESSES) {
    await burn();
    return { ok: false, error: "rate_limited", status: 429 };
  }
  const row =
    account &&
    (await env.DB.prepare(
      "SELECT id, expires_at, used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset_code' AND token_hash = ?2",
    )
      .bind(account.user_id, await hashAuthCode("reset_code", account.user_id, code))
      .first<{ id: string; expires_at: number; used_at: number | null }>());
  if (!account || !row || row.used_at !== null || row.expires_at <= now) {
    if (attempt >= RESET_CODE_GUESSES) await burn();
    return { ok: false, error: "invalid_code", status: 422 };
  }
  return { ok: true, account, tokenId: row.id, riskKey };
}

const codeFailure = (c: Context<AppBindings>, checked: Extract<CheckedCode, { ok: false }>) =>
  c.json({ error: checked.error }, checked.status);

// POST /code/request {email} — sempre 200; o trabalho variável roda depois da resposta.
authResetRoutes.post("/code/request", zValidator("json", resetRequestSchema), async (c) => {
  const normEmail = c.req.valid("json").email.trim().toLowerCase();
  const account = await findResetAccount(c.env.DB, normEmail);
  if (account) {
    afterResponse(
      c,
      issueAuthCode(c.env, "reset_code", account.user_id, normEmail, (code) => resetCodeEmail(code, account.locale)),
    );
  }
  return c.json({ ok: true });
});

// POST /code/keys {email, code} — confere o código SEM consumir e diz se a conta tem chave mestra
// (mk_wrapped_rc, só abre com o código de recuperação) ou não (null). O app usa isto para saber
// qual aviso mostrar antes de confirmar.
authResetRoutes.post("/code/keys", zValidator("json", resetCodeKeysSchema), async (c) => {
  const { email, code } = c.req.valid("json");
  const checked = await checkResetCode(c.env, email.trim().toLowerCase(), code);
  if (!checked.ok) return codeFailure(c, checked);
  const keys = await c.env.DB.prepare("SELECT mk_wrapped_rc FROM user_keys WHERE user_id = ?1")
    .bind(checked.account.user_id)
    .first<{ mk_wrapped_rc: string }>();
  return c.json({ mk_wrapped_rc: keys?.mk_wrapped_rc ?? null });
});

// POST /code/confirm {email, code, password, mk_wrapped_pw?, mk_wrapped_rc?} — a mesma semântica do
// /confirm por link: keys_rewrap_required antes de consumir, consumo atômico, todas as sessões caem
// e user_keys é regravado no mesmo batch. No fim abre uma sessão nova só para este aparelho.
authResetRoutes.post("/code/confirm", zValidator("json", resetCodeConfirmSchema), async (c) => {
  const { email, code, password, mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const checked = await checkResetCode(c.env, normEmail, code);
  if (!checked.ok) return codeFailure(c, checked);
  const userId = checked.account.user_id;

  const hasKeys = await c.env.DB.prepare("SELECT 1 FROM user_keys WHERE user_id = ?1").bind(userId).first();
  if (hasKeys && !mk_wrapped_pw) return c.json({ error: "keys_rewrap_required" }, 422);

  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), checked.tokenId)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_code" }, 422);

  const secret = await hashPassword(password);
  const db = c.env.DB;
  const batch = [
    checked.account.has_password
      ? db
          .prepare("UPDATE auth_identities SET secret = ?1 WHERE user_id = ?2 AND provider = 'password'")
          .bind(secret, userId)
      : db
          .prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret, email)
         VALUES (?1, ?2, 'password', ?3, ?4, ?3)`,
          )
          .bind(crypto.randomUUID(), userId, normEmail, secret),
    // O código chegou no e-mail: vale como confirmação de quem ainda não tinha confirmado.
    db
      .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1")
      .bind(userId),
    db.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId),
    // Senha nova libera a entrada pausada por senhas erradas e zera os palpites deste código.
    db
      .prepare("DELETE FROM auth_login_risk WHERE risk_key IN (?1, ?2)")
      .bind(checked.riskKey, await accountLockKey(normEmail)),
  ];
  if (mk_wrapped_pw) {
    batch.push(
      mk_wrapped_rc
        ? db
            .prepare(
              "UPDATE user_keys SET mk_wrapped_pw = ?1, mk_wrapped_rc = ?2, updated_at = datetime('now') WHERE user_id = ?3",
            )
            .bind(mk_wrapped_pw, mk_wrapped_rc, userId)
        : db
            .prepare("UPDATE user_keys SET mk_wrapped_pw = ?1, updated_at = datetime('now') WHERE user_id = ?2")
            .bind(mk_wrapped_pw, userId),
    );
  }
  await db.batch(batch);
  await startSession(c, userId);
  return c.json({ ok: true });
});

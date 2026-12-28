import { acquireBillingLock, closeBillingAccount } from "../lib/billingLifecycle";
import { ensurePriceCountry, ipCountry } from "../lib/priceCountry";
// worker/routes/auth.ts — auth MVP: registro/login por password, sessão D1, /me, logout.
// provider='password' em auth_identities; OAuth/passkey entram depois sem migração (schema pronto).

import { Hono } from "hono";
import { exportAssistant, removeAssistantFiles } from "../assistant/privacy";
import { zValidator } from "../lib/validator";
import {
  loginSchema,
  googleLoginSchema,
  appleLoginSchema,
  appleLinkSchema,
  registerSchema,
  updateMeSchema,
  deviceContextSchema,
  accountProgressSchema,
  HINT_KEY_PATTERN,
  changePasswordSchema,
  deleteAccountSchema,
  verifyConfirmSchema,
  signupVerifyConfirmSchema,
  unlockRequestSchema,
} from "../../shared/schemas";
import { accountLockKey, afterResponse, hashAuthCode, issueAuthCode, recordAttempt } from "../auth/codes";
import type { AppBindings, Env } from "../env";
import { hashPassword, verifyPassword, needsRehash, DUMMY_SECRET } from "../auth/password";
import { startSession, endSession, resolveUserId, currentSessionId, hashToken } from "../auth/session";
import { verifyTurnstile } from "../lib/turnstile";
import { verifyGoogleCredential } from "../lib/googleIdentity";
import {
  APPLE_BUNDLE_ID,
  appleAuthorizeUrl,
  appleRedirectUri,
  exchangeAppleCode,
  revokeAppleToken,
  sha256Hex,
  verifyAppleIdentityToken,
  type AppleIdentity,
} from "../lib/appleIdentity";
import { openSecret, sealSecret } from "../lib/secretEnvelope";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";
import { sendEmail, verifyEmail, verifySignupEmail, unlockEmail, existingAccountEmail } from "../lib/email";
import { decryptRowsForExport } from "../lib/exportCrypto";
import { getOrCreateDek } from "../lib/contentCrypto";
import { isPremiumTheme, PREMIUM_THEMES } from "../../shared/themes";
import { updateAccountPreferences } from "../account/preferences";
import { markInternalByDomain } from "../lib/internalAccounts";
import { RETIRED_SOURCE_TYPES } from "../../shared/retiredTools";
import { planSql } from "../lib/entitlements";
import { dailyOpenStatement, recordDailyOpen, recordFirstOpenOfDay } from "../lib/productMetrics";
import { decorateSourceConfigForClient, type SectionLabelsRow, type PlannerTextRow } from "../lib/sourceCrypto";

export const authRoutes = new Hono<AppBindings>();

interface UserRow {
  id: string;
  display_name: string | null;
  avatar: string | null;
  email: string | null; // provider_uid da identity 'password' (JOIN) — NÃO mora em users
  locale: string;
  theme: string;
  color_mode: string;
  plan: string;
  role: string;
  is_demo: number;
  email_verified_at: string | null;
  active_scenario_id: string | null;
  currency: string | null; // ISO-4217 de exibição (AJ1); null = 'BRL' legado
  region: string | null;
  price_country: string | null;
  time_zone: string | null;
  week_start: number | null;
  hour_cycle: string;
  date_format: string;
  has_password: number;
  created_at: string;
  onboarded_at: string | null;
  hints_seen: string | null;
  product_metrics_enabled: number;
  rhythm_progress_hidden: number;
  rhythm_celebrations_hidden: number;
  friends_hidden: number;
  nudge_push_off: number;
}

// O e-mail vive na identidade, não em users. Password mantém o e-mail em provider_uid por
// compatibilidade; OAuth guarda o `sub` em provider_uid e o e-mail verificado na coluna email.
const USER_SELECT = `
  SELECT u.id, u.display_name, u.avatar, u.locale, u.theme, u.color_mode,
         -- O plano sai da mesma fonte do /billing/status (planSql, worker/lib/entitlements.ts).
         CASE WHEN ${planSql("u")} THEN 'paid' WHEN u.plan = 'paid' THEN 'free' ELSE u.plan END AS plan,
         u.role, u.is_demo,
         u.email_verified_at, u.active_scenario_id, u.currency, u.created_at,
         u.onboarded_at, u.hints_seen,
         u.product_metrics_enabled, u.rhythm_progress_hidden, u.rhythm_celebrations_hidden, u.friends_hidden, u.nudge_push_off,
         u.region, u.price_country, u.time_zone, u.week_start, u.hour_cycle, u.date_format,
         COALESCE(
           (SELECT p.provider_uid FROM auth_identities p
            WHERE p.user_id = u.id AND p.provider = 'password' LIMIT 1),
           (SELECT o.email FROM auth_identities o
            WHERE o.user_id = u.id AND o.email IS NOT NULL ORDER BY o.created_at LIMIT 1)
         ) AS email,
         EXISTS(SELECT 1 FROM auth_identities hp
                WHERE hp.user_id = u.id AND hp.provider = 'password' AND hp.secret IS NOT NULL) AS has_password
  FROM users u
  WHERE u.id = ?1`;

const fetchUser = (db: Env["DB"], userId: string) => db.prepare(USER_SELECT).bind(userId).first<UserRow>();

const parseHintsSeen = (raw: string | null): string[] => {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value)
      ? value.filter((key): key is string => typeof key === "string" && HINT_KEY_PATTERN.test(key))
      : [];
  } catch {
    return [];
  }
};

const publicUser = (u: UserRow, themeClaims: string[]) => ({
  id: u.id,
  display_name: u.display_name,
  avatar: u.avatar ?? null,
  email: u.email, // identidade primária no client (Ajustes → Conta); NUNCA exposta entre membros
  email_verified: u.email_verified_at != null,
  has_password: u.has_password === 1,
  locale: u.locale,
  region: u.region ?? null,
  // País de preço (#67): só o Plano lê; o aparelho não o reescreve.
  price_country: u.price_country ?? null,
  time_zone: u.time_zone ?? null,
  week_start: u.week_start ?? null,
  hour_cycle: u.hour_cycle,
  date_format: u.date_format,
  theme: u.theme,
  color_mode: u.color_mode,
  plan: u.plan,
  role: u.role === "mod" ? "mod" : "user",
  is_demo: u.is_demo === 1,
  active_scenario_id: u.active_scenario_id ?? null,
  currency: u.currency ?? null, // null = 'BRL' legado; o client aplica o default na máscara
  theme_claims: themeClaims, // temas destravados (N23) — o front do paywall futuro lê daqui
  // Quando a conta nasceu — a idade da conta vem DAQUI, nunca de deduzir "já tem fontes?" (quem
  // aceita convite chega ao 1º acesso COM conteúdo e não é veterano).
  created_at: u.created_at,
  onboarded_at: u.onboarded_at ?? null,
  hints_seen: parseHintsSeen(u.hints_seen),
  product_metrics_enabled: u.product_metrics_enabled === 1,
  rhythm_progress_hidden: u.rhythm_progress_hidden === 1,
  rhythm_celebrations_hidden: u.rhythm_celebrations_hidden === 1,
  friends_hidden: u.friends_hidden === 1,
  nudge_push_off: u.nudge_push_off === 1,
});

// N23 · RESGATE DE TEMAS ---------------------------------------------------------------------
// Lê os temas que a conta já destravou (escopo por user_id, CONTRACTS §9). Ordena por adoção
// (claimed_at) e desempata pelo id do tema — determinístico quando dois claims caem no mesmo segundo.
const listThemeClaims = async (db: Env["DB"], userId: string): Promise<string[]> => {
  const rows = await db
    .prepare("SELECT theme FROM theme_claims WHERE user_id = ?1 ORDER BY claimed_at, theme")
    .bind(userId)
    .all<{ theme: string }>();
  return (rows.results ?? []).map((r) => r.theme);
};

// Garante que o tema ATUAL da conta tem um claim e devolve TODOS os destravados. INSERT OR IGNORE
// é idempotente na UNIQUE(user_id, theme) — trocar de tema ida-e-volta não duplica.
//
// 2026-09-03 · SÓ TEMA LIVRE É SEMEADO AQUI. Até esta data o auto-cura semeava o tema ATUAL, seja
// qual fosse, e isso era inofensivo porque todo tema era livre. Com Jade/Ametista/Safira/Granada/
// Musgo pagos, manter o comportamento antigo significaria: assinar um mês, passear pelo catálogo e
// sair com claim PERMANENTE de tudo — exatamente o que a decisão de produto proíbe.
//
// O direito adquirido de quem usava Jade/Ametista ANTES do paywall não depende mais deste caminho:
// ele foi congelado de uma vez em migrations/0049, de forma auditável. Aqui sobra o que sempre foi
// verdade — tema livre é livre — e o acesso a tema Premium passa a vir do PLANO, que é temporário
// por natureza (ver canUseTheme em shared/themes.ts).
const claimAndListThemes = async (db: Env["DB"], userId: string, currentTheme: string): Promise<string[]> => {
  if (!isPremiumTheme(currentTheme)) {
    await db
      .prepare("INSERT OR IGNORE INTO theme_claims (id, user_id, theme) VALUES (?1, ?2, ?3)")
      .bind(crypto.randomUUID(), userId, currentTheme)
      .run();
  }
  return listThemeClaims(db, userId);
};

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24h — confirmar e-mail não tem pressa
/** Tabelas de versão do sync com owner_id e sem FK para users (a de acompanhamentos de Leitura
 *  é limpa à parte, no mesmo batch). Nome fixo: entra no SQL. */
const SYNC_VERSION_TABLES = [
  "task",
  "list",
  "shopping",
  "reading",
  "rhythm",
  "cycle",
  "workout",
  "academic",
  "note",
  "agenda",
  "writing",
  "organization",
].map((tool) => `${tool}_sync_versions`);

const LOGIN_RISK_TTL_MS = 15 * 60 * 1000;
const LOGIN_RISK_THRESHOLD = 2;
const SIGNUP_CODE_RISK_THRESHOLD = 5;
/** Senhas erradas seguidas para o MESMO e-mail, de qualquer IP, até a entrada por senha pausar. */
const ACCOUNT_LOCK_THRESHOLD = 5;
/** Quanto a entrada por senha fica pausada sem o código de desbloqueio. */
const ACCOUNT_LOCK_MS = 30 * 60 * 1000;
/** Senhas erradas de um mesmo IP, somando todas as contas, antes de recusar por um tempo. */
const LOGIN_IP_FAILURE_LIMIT = 30;
/** Cadastros sem Turnstile (app nativo) por IP numa hora. */
const NATIVE_REGISTER_IP_LIMIT = 10;
const NATIVE_REGISTER_WINDOW_MS = 60 * 60 * 1000;

async function loginRiskKey(email: string, ip: string | undefined): Promise<string> {
  return hashToken(`${ip ?? "unknown"}\n${email}`);
}
const loginIpKey = (ip: string | undefined) => hashToken(`login-ip\n${ip ?? "unknown"}`);
const unlockCodeRiskKey = (email: string) => hashToken(`unlock-code\n${email}`);

/**
 * O app nativo não carrega o Turnstile: ele roda em localhost dentro do WebView, onde a chave do
 * site não vale. Ele se identifica por este cabeçalho e passa a ser protegido por limite por IP,
 * bloqueio por conta e código por e-mail. Sem atestado do aparelho, qualquer cliente pode mandar
 * o cabeçalho: o risco foi aceito (#81) e a proteção real é o limite + o código.
 * Apps 1.0.0 a 1.0.2 não mandam o cabeçalho e seguem pelo caminho de antes.
 */
const isNativeClient = (c: Context<AppBindings>) => c.req.header("X-Eutimea-Client") === "native";

/** A entrada por senha deste e-mail está pausada? Conta e-mail inexistente do mesmo jeito. */
async function accountLocked(db: Env["DB"], key: string, now: number): Promise<boolean> {
  const row = await db
    .prepare("SELECT attempts, expires_at FROM auth_login_risk WHERE risk_key = ?1")
    .bind(key)
    .first<{ attempts: number; expires_at: number }>();
  return !!row && row.expires_at > now && row.attempts >= ACCOUNT_LOCK_THRESHOLD;
}

async function loginRiskAttempts(db: Env["DB"], key: string, now: number): Promise<number> {
  const row = await db
    .prepare("SELECT attempts, expires_at FROM auth_login_risk WHERE risk_key = ?1")
    .bind(key)
    .first<{ attempts: number; expires_at: number }>();
  if (!row || row.expires_at <= now) {
    if (row) await db.prepare("DELETE FROM auth_login_risk WHERE risk_key = ?1").bind(key).run();
    return 0;
  }
  return row.attempts;
}

const recordLoginFailure = (db: Env["DB"], key: string, now: number, ttlMs = LOGIN_RISK_TTL_MS) =>
  recordAttempt(db, key, now, ttlMs);

/** Emite (ou re-emite) o token de confirmação de e-mail e envia o link. Um pedido novo invalida
 *  os anteriores. Sem binding EMAIL, o sendEmail loga o link no console (dev) — a conta funciona
 *  do mesmo jeito (o cadastro NUNCA depende disto). */
async function issueVerifyToken(env: Env, userId: string, email: string, locale?: string | null): Promise<void> {
  const token = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify'").bind(userId),
    env.DB.prepare(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES (?1, ?2, 'verify', ?3, ?4, ?5)`,
    ).bind(crypto.randomUUID(), userId, await hashToken(token), now + VERIFY_TTL_MS, now),
  ]);
  const base = env.APP_URL ?? "http://localhost:8787";
  // Assunto e corpo no idioma do usuário (users.locale); fallback pt embutido no template.
  await sendEmail(env, {
    to: email,
    ...verifyEmail(`${base}/verify-email#token=${token}`, locale),
  });
}

const issueSignupCode = (env: Env, userId: string, email: string, locale?: string | null) =>
  issueAuthCode(env, "verify_signup", userId, email, (code) => verifySignupEmail(code, locale));

const issueUnlockCode = (env: Env, userId: string, email: string, locale?: string | null, keepValid = false) =>
  issueAuthCode(env, "login_unlock", userId, email, (code) => unlockEmail(code, locale), keepValid);

/** Onde o e-mail de confirmação não existe e a conta entra confirmada: o dev local e o staging
 *  (APP_ENV = "staging", sem binding de e-mail). Produção nunca cai aqui. */
function isLocalDevelopment(env: Env, requestUrl: string): boolean {
  if (env.APP_ENV === "staging") return true;
  return env.APP_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(requestUrl).hostname);
}

async function confirmDevelopmentEmail(db: Env["DB"], user: UserRow): Promise<UserRow> {
  const verifiedAt = user.email_verified_at ?? new Date().toISOString();
  await db.batch([
    db
      .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?1) WHERE id = ?2")
      .bind(verifiedAt, user.id),
    db.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify_signup'").bind(user.id),
  ]);
  return { ...user, email_verified_at: verifiedAt };
}

// Registro por senha exige código, exceto no Worker de desenvolvimento servido em loopback.
authRoutes.post("/register", zValidator("json", registerSchema), async (c) => {
  const {
    email,
    password,
    display_name,
    locale,
    region,
    time_zone,
    week_start,
    hour_cycle,
    date_format,
    turnstile_token,
  } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();

  // Captcha (Turnstile) SÓ quando o segredo existe no ambiente: produção liga via
  // `wrangler secret put`, dev local segue sem fricção. Com segredo, token é obrigatório
  // e verificado server-side — a UI sozinha não decide nada.
  if (c.env.TURNSTILE_SECRET_KEY && !turnstile_token && isNativeClient(c)) {
    // App nativo: sem Turnstile, com teto de cadastros por IP no próprio banco (vale entre
    // isolates e PoPs, diferente do limitador em memória). O código por e-mail segue obrigatório.
    const ip = c.req.header("CF-Connecting-IP");
    const registerKey = await hashToken(`register-ip\n${ip ?? "unknown"}`);
    const count = await recordLoginFailure(c.env.DB, registerKey, Date.now(), NATIVE_REGISTER_WINDOW_MS);
    if (count > NATIVE_REGISTER_IP_LIMIT) return c.json({ error: "rate_limited" }, 429);
  } else if (c.env.TURNSTILE_SECRET_KEY) {
    const ip = c.req.header("CF-Connecting-IP");
    const human =
      !!turnstile_token &&
      (await verifyTurnstile(turnstile_token, c.env.TURNSTILE_SECRET_KEY, ip, {
        action: "register",
        hostname: new URL(c.req.url).hostname,
      }));
    if (!human) return c.json({ error: "captcha_failed" }, 422);
  }

  // Equal public response for new/existing emails. Password work runs in both branches.
  const secret = await hashPassword(password);
  const existing = await c.env.DB.prepare(
    "SELECT user_id,secret FROM auth_identities WHERE LOWER(COALESCE(email,provider_uid))=?1 LIMIT 1",
  )
    .bind(normEmail)
    .first<{ user_id: string; secret: string | null }>();
  const knownPassword = await verifyPassword(password, existing?.secret ?? DUMMY_SECRET);
  if (existing) {
    const user = await fetchUser(c.env.DB, existing.user_id);
    if (user && existing.secret && knownPassword && isLocalDevelopment(c.env, c.req.url)) {
      const verified = await confirmDevelopmentEmail(c.env.DB, user);
      await startSession(c, user.id);
      const claims = await claimAndListThemes(c.env.DB, user.id, user.theme);
      return c.json({ user: publicUser(verified, claims) }, 201);
    }
    if (user && !user.email_verified_at && existing.secret && knownPassword) {
      await issueSignupCode(c.env, existing.user_id, normEmail, user.locale);
    } else {
      await sendEmail(c.env, { to: normEmail, ...existingAccountEmail(user?.locale, c.env.APP_URL) });
    }
    return c.json({ verification_required: true }, 201);
  }
  const userId = crypto.randomUUID();
  // O Agora começa VAZIO (decisão 2026-07-07): o registro NÃO semeia mais o pool do picker.
  // A pessoa preenche as próprias atividades; a página do Agora (/now) explica o que é e cria
  // o picker singleton (vazio) na 1ª visita, acha-ou-cria. O onboarding segue ignorando o
  // picker (o Gate conta só type != 'picker'), então um Agora vazio não altera aquele fluxo.

  // A conta nasce SEM PASTA NENHUMA (decisão 2026-09-02, substitui a de 2026-07-03). O registro
  // semeava Trabalho/Estudos/Saúde/Casa/Pessoal — uma taxonomia arbitrária que a pessoa tinha que
  // desmontar antes de montar a dela. A Biblioteca de uma conta nova mostra o caminho de criar a
  // primeira pasta; nada é pré-decidido por nós. Contas ANTIGAS não são tocadas (sem migration):
  // aquelas pastas viraram dado do usuário no instante em que foram gravadas.

  // ORDEM CRÍTICA — a conta TEM que existir antes de qualquer cifra.
  //
  // `getOrCreateDek` GRAVA a chave da conta em `content_keys`, cuja user_id tem FK pra `users`.
  // Enquanto a cifra esteve desligada em produção ele devolvia null sem gravar nada, e chamá-lo
  // antes do INSERT do usuário passava despercebido.
  // Ligada a cifra (CONTENT_KEK em produção, 2026-08-01), esse mesmo caminho virou
  // "FOREIGN KEY constraint failed" e derrubou TODO cadastro novo com 500 — sem ninguém notar,
  // porque o dev local roda sem KEK e os testes criavam usuário direto no banco, nunca pela rota.
  //
  // Por isso o registro acontece em DOIS lotes: identidade primeiro, chave depois.
  await c.env.DB.batch([
    c.env.DB.prepare(
      // theme explícito: o default do schema ('base-dark') é placeholder; o tema real é 'tinta'
      // (2026-09-03 — o padrão da marca, espelha DEFAULT_THEME em src/theme/applyTheme.ts). Ele é
      // LIVRE, o que importa agora que existe tema pago: conta nova nunca nasce num tema que ela
      // não pode usar. Usuário existente mantém o que já escolheu. locale: o que o cliente
      // detectou (navegador/sistema); ausente → 'en' (estratégia de alcance).
      `INSERT INTO users
        (id, display_name, theme, locale, region, time_zone, week_start, hour_cycle, date_format)
       VALUES (?1, ?2, 'tinta', ?3, ?4, ?5, ?6, ?7, ?8)`,
    ).bind(
      userId,
      display_name ?? null,
      locale ?? "en",
      region ?? null,
      time_zone ?? null,
      week_start ?? null,
      hour_cycle ?? "auto",
      date_format ?? "auto",
    ),
    c.env.DB.prepare(
      "INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret, email) VALUES (?1, ?2, 'password', ?3, ?4, ?3)",
    ).bind(crypto.randomUUID(), userId, normEmail, secret),
  ]);

  // A DEK da conta nasce AQUI, explicitamente. Até 2026-09-02 ela vinha de CARONA: cifrar as
  // pastas padrão chamava getOrCreateDek de passagem. Com as pastas fora, a chave passaria a ser
  // criada só no primeiro conteúdo — e o 500 de "FOREIGN KEY constraint failed" que já derrubou
  // TODO cadastro novo em produção (ver o bloco ORDEM CRÍTICA acima) deixaria de aparecer no
  // cadastro pra reaparecer, silencioso, na primeira vez que a pessoa criasse qualquer coisa.
  // Toda conta nasce com a própria chave, e uma KEK quebrada falha alto, na porta.
  await getOrCreateDek(c.env.DB, c.env, userId);
  await markInternalByDomain(c.env, userId);

  const user = await fetchUser(c.env.DB, userId);
  // Semeia o claim do tema com que a conta nasce — o direito adquirido começa aqui.
  const claims = await claimAndListThemes(c.env.DB, userId, user!.theme);
  if (isLocalDevelopment(c.env, c.req.url)) {
    const verified = await confirmDevelopmentEmail(c.env.DB, user!);
    await startSession(c, userId);
    return c.json({ user: publicUser(verified, claims) }, 201);
  }
  await issueSignupCode(c.env, userId, normEmail, user!.locale);
  return c.json({ verification_required: true }, 201);
});

// Resending requires the signup password and never reveals account existence.
authRoutes.post("/verify/signup/resend", zValidator("json", loginSchema), async (c) => {
  const { email, password } = c.req.valid("json");
  const normalized = email.trim().toLowerCase();
  const identity = await c.env.DB.prepare(
    "SELECT user_id,secret FROM auth_identities WHERE provider='password' AND provider_uid=?1",
  )
    .bind(normalized)
    .first<{ user_id: string; secret: string }>();
  const valid = await verifyPassword(password, identity?.secret ?? DUMMY_SECRET);
  if (valid && identity) {
    const user = await fetchUser(c.env.DB, identity.user_id);
    if (user && !user.email_verified_at) await issueSignupCode(c.env, identity.user_id, normalized, user.locale);
  }
  return c.json({ ok: true });
});

// Login — verifica hash e abre sessão. Mensagem genérica (não vaza se o email existe).
//
// Três contadores, todos em auth_login_risk (valem entre isolates, diferente do limitador em
// memória do index.ts):
// - e-mail + IP: na web, pede o Turnstile depois de LOGIN_RISK_THRESHOLD falhas (como antes);
// - e-mail sozinho: na ACCOUNT_LOCK_THRESHOLD-ésima falha a entrada por senha pausa e um código
//   de desbloqueio vai para o e-mail da conta (web e app);
// - IP sozinho: quem testa senhas em muitos e-mails para em LOGIN_IP_FAILURE_LIMIT.
// O app nativo não passa pelo Turnstile (isNativeClient): fica com os outros dois.
authRoutes.post("/login", zValidator("json", loginSchema), async (c) => {
  const { email, password, turnstile_token } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();
  const ip = c.req.header("CF-Connecting-IP");
  const native = isNativeClient(c);
  const [riskKey, lockKey, ipKey] = await Promise.all([
    loginRiskKey(normEmail, ip),
    accountLockKey(normEmail),
    loginIpKey(ip),
  ]);

  if ((await loginRiskAttempts(c.env.DB, ipKey, now)) >= LOGIN_IP_FAILURE_LIMIT) {
    return c.json({ error: "rate_limited" }, 429);
  }

  const ident = await c.env.DB.prepare(
    `SELECT ai.user_id, ai.secret, u.locale
     FROM auth_identities ai JOIN users u ON u.id = ai.user_id
     WHERE ai.provider = 'password' AND ai.provider_uid = ?1`,
  )
    .bind(normEmail)
    .first<{ user_id: string; secret: string | null; locale: string | null }>();

  // Entrada pausada: nem a senha certa entra até o código. E-mail sem conta pausa e responde
  // igual. Se o código anterior já venceu, sai outro (quem volta depois de 20 min recebe um válido).
  if (await accountLocked(c.env.DB, lockKey, now)) {
    await verifyPassword(password, DUMMY_SECRET);
    if (ident) afterResponse(c, issueUnlockCode(c.env, ident.user_id, normEmail, ident.locale, true));
    return c.json({ error: "account_locked" }, 423);
  }

  const attempts = await loginRiskAttempts(c.env.DB, riskKey, now);
  if (c.env.TURNSTILE_SECRET_KEY && !native && attempts >= LOGIN_RISK_THRESHOLD) {
    if (!turnstile_token) return c.json({ error: "captcha_required" }, 403);
    const human = await verifyTurnstile(turnstile_token, c.env.TURNSTILE_SECRET_KEY, ip, {
      action: "login",
      hostname: new URL(c.req.url).hostname,
    });
    if (!human) return c.json({ error: "captcha_failed" }, 422);
  }

  // Sempre roda um verify (contra o hash real ou o fantasma) para não vazar a
  // existência do e-mail por diferença de tempo de resposta (timing enumeration).
  let ok = false;
  if (ident?.secret) {
    ok = await verifyPassword(password, ident.secret);
  } else {
    await verifyPassword(password, DUMMY_SECRET);
  }

  if (!ident?.secret || !ok) {
    const [failures, accountFailures] = await Promise.all([
      recordLoginFailure(c.env.DB, riskKey, now),
      recordLoginFailure(c.env.DB, lockKey, now),
      recordLoginFailure(c.env.DB, ipKey, now),
    ]);
    if (accountFailures >= ACCOUNT_LOCK_THRESHOLD) {
      await c.env.DB.prepare("UPDATE auth_login_risk SET expires_at = ?2 WHERE risk_key = ?1")
        .bind(lockKey, now + ACCOUNT_LOCK_MS)
        .run();
      if (ident) afterResponse(c, issueUnlockCode(c.env, ident.user_id, normEmail, ident.locale));
      return c.json({ error: "account_locked" }, 423);
    }
    if (c.env.TURNSTILE_SECRET_KEY && !native && failures >= LOGIN_RISK_THRESHOLD) {
      return c.json({ error: "captcha_required" }, 403);
    }
    return c.json({ error: "invalid_credentials" }, 401);
  }

  // Upgrade transparente: se a conta ainda usa parâmetros antigos (ex.: 100k), re-hasheia.
  if (needsRehash(ident.secret)) {
    await c.env.DB.prepare("UPDATE auth_identities SET secret = ?1 WHERE provider = 'password' AND provider_uid = ?2")
      .bind(await hashPassword(password), normEmail)
      .run();
  }

  // GC oportunista: sessões expiradas do próprio user saem no login (1 statement barato).
  // Sem cron no plano free, este é o momento natural — a tabela não cresce pra sempre.
  await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND expires_at <= ?2")
    .bind(ident.user_id, new Date().toISOString())
    .run();

  // O contador do IP não zera aqui: entrar na própria conta não pode apagar os palpites feitos
  // contra as outras.
  await c.env.DB.prepare("DELETE FROM auth_login_risk WHERE risk_key IN (?1, ?2)").bind(riskKey, lockKey).run();

  let user = await fetchUser(c.env.DB, ident.user_id);
  // A senha já foi validada acima. Só o ambiente de desenvolvimento em loopback dispensa e-mail.
  if (user && !user.email_verified_at && isLocalDevelopment(c.env, c.req.url)) {
    user = await confirmDevelopmentEmail(c.env.DB, user);
  }
  // Fora do desenvolvimento local, a senha correta não comprova posse do endereço. Uma conta
  // pendente recebe um código novo, sem cookie, e a tela de login vira a etapa de confirmação.
  // Google é diferente porque o provedor já atestou o e-mail.
  if (!user?.email_verified_at) {
    await issueSignupCode(c.env, ident.user_id, normEmail, user?.locale);
    return c.json({ error: "email_verification_required" }, 403);
  }

  await startSession(c, ident.user_id);
  const claims = await claimAndListThemes(c.env.DB, ident.user_id, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

type ExternalIdentity = { provider: "google" | "apple"; sub: string; email: string | null; name: string | null };
type ExternalProfile = {
  password?: string;
  display_name?: string;
  locale?: string;
  region?: string | null;
  time_zone?: string | null;
};
type ExternalResult = { userId: string } | { error: string; status: 401 | 409 };

/**
 * Google e Apple: o `sub` do provedor é a identidade, nunca o e-mail. Endereço novo cria a conta;
 * endereço que já tem conta com senha só vincula depois de conferir essa senha (o provedor nunca
 * toma uma conta pelo e-mail sozinho); endereço de outro provedor é conflito.
 */
async function signInExternal(env: Env, identity: ExternalIdentity, profile: ExternalProfile): Promise<ExternalResult> {
  const db = env.DB;
  const found = await db
    .prepare("SELECT user_id FROM auth_identities WHERE provider = ?1 AND provider_uid = ?2")
    .bind(identity.provider, identity.sub)
    .first<{ user_id: string }>();
  let userId = found?.user_id;

  if (!userId) {
    const sameEmail = identity.email
      ? await db
          .prepare(
            `SELECT user_id, provider, secret
       FROM auth_identities
       WHERE LOWER(COALESCE(email, provider_uid)) = ?1
       ORDER BY CASE provider WHEN 'password' THEN 0 ELSE 1 END
       LIMIT 1`,
          )
          .bind(identity.email)
          .first<{ user_id: string; provider: string; secret: string | null }>()
      : null;

    if (sameEmail) {
      if (sameEmail.provider !== "password" || !sameEmail.secret) {
        return { error: `${identity.provider}_account_conflict`, status: 409 };
      }
      if (!profile.password) return { error: `${identity.provider}_link_password_required`, status: 409 };
      if (!(await verifyPassword(profile.password, sameEmail.secret))) {
        return { error: "invalid_credentials", status: 401 };
      }
      await db.batch([
        db
          .prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_uid, email)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .bind(crypto.randomUUID(), sameEmail.user_id, identity.provider, identity.sub, identity.email),
        db
          .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1")
          .bind(sameEmail.user_id),
      ]);
      userId = sameEmail.user_id;
    } else {
      userId = crypto.randomUUID();
      // Sem pastas padrão, igual ao /register acima (2026-09-02).
      await db.batch([
        db
          .prepare(
            // theme explícito: default do schema é placeholder; o real é 'tinta' (espelha /register).
            `INSERT INTO users
            (id, display_name, theme, locale, region, time_zone, email_verified_at)
           VALUES (?1, ?2, 'tinta', ?3, ?4, ?5, datetime('now'))`,
          )
          .bind(
            userId,
            identity.name ?? profile.display_name ?? null,
            profile.locale ?? "en",
            profile.region ?? null,
            profile.time_zone ?? null,
          ),
        db
          .prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_uid, email)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .bind(crypto.randomUUID(), userId, identity.provider, identity.sub, identity.email),
      ]);
      await getOrCreateDek(db, env, userId); // mesma garantia do /register
    }
  }

  // Entrar pelo provedor É a confirmação do e-mail: Google e Apple só devolvem endereço que eles
  // mesmos verificaram. Os dois caminhos de CRIAÇÃO acima já gravam isso; esta linha cobre o
  // terceiro — quem já tinha a identidade de antes e seguia sem a marca. Fica no login (e não
  // numa migration) porque se conserta sozinho, na primeira vez que a pessoa entra, sem tocar em
  // conta que não voltou mais. COALESCE preserva a data original de quem já estava confirmado.
  await db
    .prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1")
    .bind(userId)
    .run();
  await markInternalByDomain(env, userId);
  return { userId };
}

async function finishExternal(c: Context<AppBindings>, userId: string, failure: string) {
  await startSession(c, userId);
  const user = await fetchUser(c.env.DB, userId);
  if (!user) return c.json({ error: failure }, 401);
  const claims = await claimAndListThemes(c.env.DB, userId, user.theme);
  return c.json({ user: publicUser(user, claims) });
}

// Google Identity Services: o navegador entrega um ID token; o Worker valida audience,
// issuer, expiração e e-mail verificado. Conta já existente só vincula após conferir a senha.
authRoutes.post("/google", zValidator("json", googleLoginSchema), async (c) => {
  const body = c.req.valid("json");
  const google = await verifyGoogleCredential(c.env, body.credential);
  if (!google) return c.json({ error: "invalid_google_credential" }, 401);
  const result = await signInExternal(
    c.env,
    { provider: "google", sub: google.sub, email: google.email, name: google.name },
    body,
  );
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return finishExternal(c, result.userId, "invalid_google_credential");
});

// --- Sign in with Apple ---------------------------------------------------------------------

/** Keeps Apple's refresh token, sealed, only to revoke it when the account is deleted. */
async function keepAppleToken(env: Env, userId: string, apple: AppleIdentity, code: string, redirectUri?: string) {
  if (!env.GOOGLE_TOKEN_KEK) return;
  const refresh = await exchangeAppleCode(env, code, apple.audience, redirectUri);
  if (!refresh) return;
  await env.DB.prepare(
    `INSERT INTO apple_tokens (user_id, client_id, sub, envelope) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id, client_id) DO UPDATE SET sub = excluded.sub, envelope = excluded.envelope, updated_at = datetime('now')`,
  )
    .bind(userId, apple.audience, apple.sub, await sealSecret(refresh, env.GOOGLE_TOKEN_KEK))
    .run();
}

/** Account deletion: Apple drops this app's grant (App Review 5.1.1(v)). A failure is logged and
 *  does not keep the account alive; the person can still remove eutimea in their Apple ID. */
async function revokeAppleTokens(env: Env, userId: string) {
  if (!env.GOOGLE_TOKEN_KEK) return;
  const rows = await env.DB.prepare("SELECT client_id, envelope FROM apple_tokens WHERE user_id = ?1")
    .bind(userId)
    .all<{ client_id: string; envelope: string }>();
  for (const row of rows.results ?? []) {
    try {
      if (!(await revokeAppleToken(env, await openSecret(row.envelope, env.GOOGLE_TOKEN_KEK), row.client_id)))
        console.error("apple_revoke_failed");
    } catch (error) {
      console.error("apple_revoke_failed", error);
    }
  }
}

// iOS: a folha nativa da Apple entrega o identity token (audience = bundle id) e o nonce cru.
authRoutes.post("/apple", zValidator("json", appleLoginSchema), async (c) => {
  const body = c.req.valid("json");
  const apple = await verifyAppleIdentityToken(body.identity_token, body.nonce, [APPLE_BUNDLE_ID]);
  if (!apple) return c.json({ error: "invalid_apple_credential" }, 401);
  const result = await signInExternal(
    c.env,
    { provider: "apple", sub: apple.sub, email: apple.email, name: body.display_name ?? null },
    body,
  );
  if ("error" in result) return c.json({ error: result.error }, result.status);
  if (body.authorization_code) await keepAppleToken(c.env, result.userId, apple, body.authorization_code);
  return finishExternal(c, result.userId, "invalid_apple_credential");
});

// Web (e o navegador do app Android): ida e volta pela Apple, que responde com form_post.
const APPLE_STATE = "eut_apple_state";
const APPLE_LINK = "eut_apple_link";
const APPLE_COOKIE_PATH = "/api/auth/apple";
type ApplePending = { state: string; nonce: string; next: string; locale?: string; region?: string; tz?: string };

/** Only a path of this site: never another origin, never a protocol-relative URL. */
function safeNext(value: string | undefined): string {
  return value && /^\/(?![/\\])[\x21-\x7e]{0,500}$/.test(value) ? value : "/";
}

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
const encodeState = (value: ApplePending) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function decodeState(value: string | undefined): ApplePending | null {
  if (!value) return null;
  try {
    const text = atob(
      value
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .padEnd(Math.ceil(value.length / 4) * 4, "="),
    );
    const parsed = JSON.parse(text) as ApplePending;
    return typeof parsed.state === "string" && typeof parsed.nonce === "string"
      ? { ...parsed, next: safeNext(parsed.next) }
      : null;
  } catch {
    return null;
  }
}

authRoutes.get("/apple/start", async (c) => {
  const pending: ApplePending = {
    state: randomHex(16),
    nonce: randomHex(32),
    next: safeNext(c.req.query("next")),
    locale: c.req.query("locale")?.slice(0, 2),
    region: c.req.query("region")?.slice(0, 8),
    tz: c.req.query("tz")?.slice(0, 64),
  };
  const url = appleAuthorizeUrl(c.env, pending.state, await sha256Hex(pending.nonce));
  if (!url) return c.redirect("/login?apple=unavailable", 302);
  // A volta é um POST vindo de appleid.apple.com: o cookie precisa de SameSite=None.
  setCookie(c, APPLE_STATE, encodeState(pending), {
    httpOnly: true,
    secure: true,
    sameSite: "None",
    path: APPLE_COOKIE_PATH,
    maxAge: 600,
  });
  return c.redirect(url, 302);
});

// Sem checagem de Origin (index.ts): quem garante a volta é o state no cookie, o nonce dentro do
// identity token e a assinatura da Apple nele.
authRoutes.post("/apple/callback", async (c) => {
  const form = await c.req.parseBody();
  const pending = decodeState(getCookie(c, APPLE_STATE));
  deleteCookie(c, APPLE_STATE, { path: APPLE_COOKIE_PATH, secure: true, sameSite: "None" });
  if (!pending || form.state !== pending.state) return c.redirect("/login?apple=failed", 303);
  if (typeof form.error === "string") return c.redirect(pending.next, 303);
  const audience = c.env.APPLE_SERVICES_ID;
  const apple =
    audience && typeof form.id_token === "string"
      ? await verifyAppleIdentityToken(form.id_token, pending.nonce, [audience])
      : null;
  if (!apple) return c.redirect("/login?apple=failed", 303);
  // `user` chega só no primeiro login com este app: {"name":{"firstName","lastName"},"email"}.
  let name: string | null = null;
  try {
    const user =
      typeof form.user === "string"
        ? (JSON.parse(form.user) as { name?: { firstName?: string; lastName?: string } })
        : null;
    name = [user?.name?.firstName, user?.name?.lastName].filter(Boolean).join(" ").trim().slice(0, 80) || null;
  } catch {
    /* sem nome */
  }
  const code = typeof form.code === "string" ? form.code : undefined;
  const result = await signInExternal(
    c.env,
    { provider: "apple", sub: apple.sub, email: apple.email, name },
    { locale: pending.locale, region: pending.region ?? null, time_zone: pending.tz ?? null },
  );
  if ("error" in result) {
    if (result.error === "apple_link_password_required" && c.env.GOOGLE_TOKEN_KEK) {
      const link = {
        sub: apple.sub,
        email: apple.email,
        name,
        audience: apple.audience,
        code,
        exp: Date.now() + 600_000,
      };
      setCookie(c, APPLE_LINK, await sealSecret(JSON.stringify(link), c.env.GOOGLE_TOKEN_KEK), {
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
        path: APPLE_COOKIE_PATH,
        maxAge: 600,
      });
      return c.redirect(`/login?apple=link&next=${encodeURIComponent(pending.next)}`, 303);
    }
    return c.redirect(`/login?apple=${result.error === "apple_account_conflict" ? "conflict" : "failed"}`, 303);
  }
  if (code) await keepAppleToken(c.env, result.userId, apple, code, appleRedirectUri(c.env));
  await startSession(c, result.userId);
  return c.redirect(pending.next, 303);
});

// A conta já existe com senha: a pessoa confirma a senha na tela de login e o Apple fica vinculado.
authRoutes.post("/apple/link", zValidator("json", appleLinkSchema), async (c) => {
  const raw = getCookie(c, APPLE_LINK);
  if (!raw || !c.env.GOOGLE_TOKEN_KEK) return c.json({ error: "apple_link_expired" }, 410);
  let link: { sub: string; email: string | null; name: string | null; audience: string; code?: string; exp: number };
  try {
    link = JSON.parse(await openSecret(raw, c.env.GOOGLE_TOKEN_KEK));
  } catch {
    return c.json({ error: "apple_link_expired" }, 410);
  }
  if (link.exp < Date.now()) return c.json({ error: "apple_link_expired" }, 410);
  const result = await signInExternal(
    c.env,
    { provider: "apple", sub: link.sub, email: link.email, name: link.name },
    { password: c.req.valid("json").password },
  );
  if ("error" in result) return c.json({ error: result.error }, result.status);
  deleteCookie(c, APPLE_LINK, { path: APPLE_COOKIE_PATH, secure: true, sameSite: "Lax" });
  if (link.code)
    await keepAppleToken(
      c.env,
      result.userId,
      { sub: link.sub, email: link.email, audience: link.audience },
      link.code,
      appleRedirectUri(c.env),
    );
  return finishExternal(c, result.userId, "invalid_apple_credential");
});

// Quem sou eu — hidrata o client no boot. 401 se não há sessão válida.
authRoutes.get("/me", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  // Retroativo (N23) no mesmo lote: o claim do tema livre atual sai do próprio users, para o boot
  // pagar uma ida ao D1 depois da sessão, não três.
  // A abertura do dia vai no mesmo lote: antes ela dependia do PATCH /device-context, que o cliente
  // só manda quando falta região ou fuso, e quase nenhuma abertura era contada.
  const [user, , claims, opened] = await c.env.DB.batch<UserRow | { theme: string }>([
    c.env.DB.prepare(USER_SELECT).bind(userId),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO theme_claims (id, user_id, theme)
       SELECT ?2, id, theme FROM users WHERE id = ?1 AND theme NOT IN (SELECT value FROM json_each(?3))`,
    ).bind(userId, crypto.randomUUID(), JSON.stringify(PREMIUM_THEMES)),
    c.env.DB.prepare("SELECT theme FROM theme_claims WHERE user_id = ?1 ORDER BY claimed_at, theme").bind(userId),
    dailyOpenStatement(c.env.DB, userId),
  ]);
  const row = user.results[0] as UserRow | undefined;
  if (!row) return c.json({ error: "unauthorized" }, 401);
  if (opened?.meta.changes === 1) await recordFirstOpenOfDay(c.env, userId);
  // Conta nova (ou anterior ao #67): o primeiro /me fixa o país de preço pelo IP, fuso e idioma.
  if (!row.price_country)
    row.price_country =
      (
        await ensurePriceCountry(
          c.env,
          userId,
          ipCountry((n) => c.req.header(n)),
        )
      ).country || null;
  return c.json({
    user: publicUser(
      row,
      (claims.results as { theme: string }[]).map((r) => r.theme),
    ),
  });
});

// PATCH /me — atualiza escolhas pessoais de perfil (tema, modo, idioma, nome e moeda).
// /auth/* é montado SEM requireAuth (register/login precisam ser públicos), então a sessão é
// resolvida manualmente aqui — mesma lógica do GET /me acima.
authRoutes.patch("/me", zValidator("json", updateMeSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const result = await updateAccountPreferences(c.env, userId, c.req.valid("json"));
  if (!result.ok)
    return c.json(
      {
        error: result.error,
        ...(result.error === "premium_required" ? { feature: "themes", theme: result.theme } : {}),
      },
      result.status,
    );

  const user = await fetchUser(c.env.DB, userId);
  // N23: quando o tema muda, o novo vira um claim (INSERT OR IGNORE = idempotente); numa mudança que
  // não mexe no tema, re-semear o atual é no-op. É aqui que "adotou o tema → fica com ele" acontece.
  const claims = await claimAndListThemes(c.env.DB, userId, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

// POST /progress — marcos de primeiro uso gravados na CONTA: fim do onboarding e dicas de
// primeira visita dispensadas. Idempotente e só aditivo (COALESCE mantém a primeira data).
authRoutes.post("/progress", zValidator("json", accountProgressSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const body = c.req.valid("json");
  if (body.onboarded) {
    await c.env.DB.prepare("UPDATE users SET onboarded_at = COALESCE(onboarded_at, datetime('now')) WHERE id = ?1")
      .bind(userId)
      .run();
  }
  if (body.hint_seen) {
    const row = await c.env.DB.prepare("SELECT hints_seen FROM users WHERE id = ?1")
      .bind(userId)
      .first<{ hints_seen: string | null }>();
    const seen = parseHintsSeen(row?.hints_seen ?? null);
    if (!seen.includes(body.hint_seen)) {
      await c.env.DB.prepare("UPDATE users SET hints_seen = ?1 WHERE id = ?2")
        .bind(JSON.stringify([...seen, body.hint_seen].slice(-50)), userId)
        .run();
    }
  }
  const user = await fetchUser(c.env.DB, userId);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const claims = await claimAndListThemes(c.env.DB, userId, user.theme);
  return c.json({ user: publicUser(user, claims) });
});

// PATCH /device-context — o aparelho atualiza silenciosamente seu contexto técnico. O fuso da
// conta é a fonte única (eventos, Hoje, Ritmo, Estatísticas, cotas) e só muda em Ajustes
// (PATCH /me): aqui o aparelho apenas preenche uma conta que ainda não tem fuso. Apps antigos
// continuam mandando o fuso a cada abertura; o COALESCE os deixa sem efeito.
authRoutes.patch("/device-context", zValidator("json", deviceContextSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);

  const body = c.req.valid("json");
  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;
  if (body.region !== undefined) {
    sets.push(`region = ?${n}`);
    vals.push(body.region);
    n++;
  }
  if (body.time_zone !== undefined) {
    sets.push(`time_zone = COALESCE(time_zone, ?${n})`);
    vals.push(body.time_zone);
    n++;
  }
  if (sets.length === 1) return c.json({ error: "nothing_to_update" }, 400);

  await c.env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?${n}`)
    .bind(...vals, userId)
    .run();
  await recordDailyOpen(c.env, userId);
  const user = await fetchUser(c.env.DB, userId);
  const claims = await claimAndListThemes(c.env.DB, userId, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

authRoutes.post("/logout", async (c) => {
  const expected = c.req.header("X-Eutimea-Account");
  if (expected !== undefined) {
    const userId = await resolveUserId(c);
    // A conferência nunca autoriza. Uma sessão já expirada ainda pode sair.
    if (userId && expected !== userId) return c.json({ error: "account_mismatch" }, 409);
  }
  await endSession(c, { clearCookie: expected === undefined });
  return c.json({ ok: true });
});

// Encerra as outras sessões da conta (aparelho perdido, computador emprestado); esta continua.
authRoutes.post("/logout-others", async (c) => {
  const userId = await resolveUserId(c);
  const keep = await currentSessionId(c);
  if (!userId || !keep) return c.json({ error: "unauthorized" }, 401);
  const result = await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND id != ?2")
    .bind(userId, keep)
    .run();
  return c.json({ ok: true, ended: result.meta.changes ?? 0 });
});

// --- GESTÃO DE CONTA (logado) --------------------------------------------------------
// /auth/* é público (sem requireAuth), então cada rota daqui resolve a sessão à mão, como o /me.

// POST /password — troca a senha estando logado: confere a atual, grava a nova, derruba as
// OUTRAS sessões (higiene) mantendo a deste dispositivo viva. PBKDF2 a 100k (NÃO subir — trava
// o workerd; ver worker/auth/password.ts).
//
// Cifra em repouso (CHECKLIST_CIFRA PR1, falha catastrófica #1): a MK do usuário é embrulhada
// pela senha (KEK derivada dela). Se a senha muda e o envelope NÃO é re-embrulhado no mesmo
// request, o envelope velho fica órfão — só a senha ANTIGA abre a MK — e todo o conteúdo cifrado
// vira ilegível pra sempre (é zero-knowledge; o worker não tem como recuperar nada). A guarda
// abaixo recusa a troca pra quem TEM chave (`user_keys`) e não trouxe `mk_wrapped_pw` novo; quem
// nunca ativou cifra (a esmagadora maioria hoje) passa direto, sem mudança de comportamento.
authRoutes.post("/password", zValidator("json", changePasswordSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const { current_password, new_password, mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");

  const ident = await c.env.DB.prepare(
    "SELECT secret FROM auth_identities WHERE user_id = ?1 AND provider = 'password'",
  )
    .bind(userId)
    .first<{ secret: string | null }>();
  if (!ident?.secret || !(await verifyPassword(current_password, ident.secret))) {
    return c.json({ error: "wrong_password" }, 401);
  }

  const hasKeys = await c.env.DB.prepare("SELECT 1 FROM user_keys WHERE user_id = ?1").bind(userId).first();
  if (hasKeys && !mk_wrapped_pw) {
    return c.json({ error: "keys_rewrap_required" }, 422);
  }

  const secret = await hashPassword(new_password);
  const keep = await currentSessionId(c); // hash da sessão atual — sobrevive à troca
  const batch = [
    c.env.DB.prepare("UPDATE auth_identities SET secret = ?1 WHERE user_id = ?2 AND provider = 'password'").bind(
      secret,
      userId,
    ),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND id != ?2").bind(userId, keep ?? ""),
  ];
  // Atomicidade (mesmo batch): senha nova e envelope novo sobem juntos ou nenhum dos dois sobe.
  // mk_wrapped_rc é OPCIONAL aqui de propósito — trocar senha não muda a KEK do recovery code
  // (ela deriva do código, não da senha), então o cliente normalmente só manda mk_wrapped_pw.
  if (mk_wrapped_pw) {
    if (mk_wrapped_rc) {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, mk_wrapped_rc = ?2, updated_at = datetime('now') WHERE user_id = ?3",
        ).bind(mk_wrapped_pw, mk_wrapped_rc, userId),
      );
    } else {
      batch.push(
        c.env.DB.prepare(
          "UPDATE user_keys SET mk_wrapped_pw = ?1, updated_at = datetime('now') WHERE user_id = ?2",
        ).bind(mk_wrapped_pw, userId),
      );
    }
  }
  await c.env.DB.batch(batch);
  return c.json({ ok: true });
});

// DELETE /me — apaga a conta (LGPD). Deleção CASCADE escopada por user_id em TODA tabela do
// usuário (CONTRACTS §9: nenhum query sem user_id — o apagar também). Batch atômico; depois
// encerra a sessão. Autoria de itens em fontes de OUTROS donos vira NULL (não derruba o item deles).
authRoutes.delete("/me", zValidator("json", deleteAccountSchema), async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const expected = c.req.header("X-Eutimea-Account");
  // Confere a conta exibida no cliente antes de reautenticar/apagar qualquer dado.
  if (expected !== undefined && expected !== userId) return c.json({ error: "account_mismatch" }, 409);
  // re-auth: apagar é IRREVERSÍVEL → exige a senha atual quando a conta tem senha (mesmo padrão do
  // trocar-senha; um cookie roubado/replay não basta pra destruir tudo).
  const { current_password } = c.req.valid("json");
  const pwIdent = await c.env.DB.prepare(
    "SELECT secret FROM auth_identities WHERE user_id = ?1 AND provider = 'password'",
  )
    .bind(userId)
    .first<{ secret: string | null }>();
  if (pwIdent?.secret && !(current_password && (await verifyPassword(current_password, pwIdent.secret)))) {
    return c.json({ error: "wrong_password" }, 401);
  }
  const db = c.env.DB;

  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireBillingLock(db, userId);
    await closeBillingAccount(c.env, userId);
  } catch {
    await release?.();
    return c.json({ error: "billing_cancellation_failed" }, 503);
  }
  try {
    await removeAssistantFiles(c.env, userId);
    await revokeAppleTokens(c.env, userId);
    await db.batch([
      // Sign in with Apple: o refresh token cifrado, já revogado acima.
      db.prepare("DELETE FROM apple_tokens WHERE user_id = ?1").bind(userId),
      // Conexão Google: remove estados, vínculos e refresh token cifrado. Não apaga nada no Google.
      db.prepare("DELETE FROM google_calendar_event_links WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM google_calendar_native_receipts WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM google_calendar_oauth_states WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM google_calendar_connections WHERE user_id = ?1").bind(userId),
      // 1) espelho / marcações / flags
      db.prepare("DELETE FROM completion_log WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM item_flags WHERE user_id = ?1").bind(userId),
      // 2) agenda
      db.prepare("DELETE FROM agenda_exceptions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM agenda_events WHERE user_id = ?1").bind(userId),
      // 2b) caderno COMPARTILHADO — membros/convites das MINHAS notas (antes de apagá-las, senão a
      // subquery não acha) + minhas participações/convites em notas de OUTROS. Não confia no cascade
      // do D1 (mesmo padrão N23 do theme_claims), senão o id do usuário apagado sobrevive nas notas alheias.
      db
        .prepare("DELETE FROM note_page_members WHERE note_page_id IN (SELECT id FROM note_pages WHERE user_id = ?1)")
        .bind(userId),
      db
        .prepare("DELETE FROM note_invites WHERE note_page_id IN (SELECT id FROM note_pages WHERE user_id = ?1)")
        .bind(userId),
      db.prepare("DELETE FROM note_page_members WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM note_invites WHERE created_by = ?1").bind(userId),
      // 3) caderno / diversos escopados por user_id
      db
        .prepare("DELETE FROM note_image_chunks WHERE image_id IN (SELECT id FROM note_images WHERE user_id = ?1)")
        .bind(userId),
      db.prepare("DELETE FROM note_images WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM note_pages WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM suggestions WHERE user_id = ?1").bind(userId),
      db
        .prepare(
          "DELETE FROM support_ticket_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?1)",
        )
        .bind(userId),
      db.prepare("UPDATE support_ticket_messages SET author_user_id = NULL WHERE author_user_id = ?1").bind(userId),
      db.prepare("DELETE FROM support_tickets WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM assistant_messages WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM assistant_conversations WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM rhythm_milestones WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM rhythm_day_recognitions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM rhythm_progress_state WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM streak_marks WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM account_streak_state WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM streak_freezes WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM daily_missions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM weekly_cards WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM duo_weeks WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM writing_days WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM account_milestones WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM today_priorities WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM finance_book_budgets WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM friendships WHERE user_a = ?1 OR user_b = ?1").bind(userId),
      db.prepare("DELETE FROM friend_invites WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM friend_nudges WHERE from_user = ?1 OR to_user = ?1").bind(userId),
      db.prepare("DELETE FROM premium_rewards WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM theme_claims WHERE user_id = ?1").bind(userId), // N23 (a casa não confia no cascade do D1)
      db.prepare("DELETE FROM entitlements WHERE user_id = ?1").bind(userId),
      // Financeiro: filho antes do pai, porque a casa não confia no cascade do D1 (padrão N23).
      db.prepare("DELETE FROM finance_transactions WHERE user_id = ?1").bind(userId), // 0051
      db.prepare("DELETE FROM finance_accounts WHERE user_id = ?1").bind(userId), // 0051
      db.prepare("DELETE FROM finance_subscriptions WHERE user_id = ?1").bind(userId), // 0050
      db.prepare("DELETE FROM finance_books WHERE user_id = ?1").bind(userId), // 0051
      db.prepare("DELETE FROM sync_meta WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM product_metric_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM onboarding_metric_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM onboarding_action_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM onboarding_journey_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM auth_tokens WHERE user_id = ?1").bind(userId),
      // 3b) cifra em repouso (0019): sem os envelopes o ciphertext não volta pra ninguém — mas a
      // casa não confia no cascade do D1 (mesmo padrão N23), então apaga à mão.
      db.prepare("DELETE FROM content_keys WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM user_keys WHERE user_id = ?1").bind(userId),
      // 4) compartilhamento — convites que criei e minhas participações; e o que pende nas MINHAS fontes
      db
        .prepare(
          `DELETE FROM copy_invite_acceptances
       WHERE accepted_by = ?1 OR token IN (
         SELECT token FROM copy_invites
         WHERE created_by = ?1 OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)
       )`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM copy_invites
       WHERE created_by = ?1 OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM source_ownership_history
       WHERE from_user_id = ?1 OR to_user_id = ?1
          OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM source_transfer_requests
       WHERE from_user_id = ?1 OR to_user_id = ?1
          OR source_id IN (SELECT id FROM sources WHERE user_id = ?1)`,
        )
        .bind(userId),
      db.prepare("DELETE FROM share_invites WHERE created_by = ?1").bind(userId),
      db.prepare("DELETE FROM share_requests WHERE from_user = ?1 OR to_user = ?1").bind(userId),
      db.prepare("DELETE FROM source_item_assignees WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM agenda_event_assignees WHERE user_id = ?1 OR assigned_by = ?1").bind(userId),
      db.prepare("DELETE FROM source_members WHERE user_id = ?1").bind(userId),
      db
        .prepare("DELETE FROM source_members WHERE source_id IN (SELECT id FROM sources WHERE user_id = ?1)")
        .bind(userId),
      db
        .prepare("DELETE FROM source_categories WHERE source_id IN (SELECT id FROM sources WHERE user_id = ?1)")
        .bind(userId),
      // autoria em fontes de OUTROS donos: solta a referência sem apagar o item alheio
      db.prepare("UPDATE source_items SET created_by = NULL WHERE created_by = ?1").bind(userId),
      // 5) estrutura própria
      db.prepare("DELETE FROM source_items WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM sources WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM categories WHERE user_id = ?1").bind(userId),
      // 0081: os gatilhos acima podem registrar tombstones durante a exclusão.
      // Limpar depois das fontes evita reter qualquer identificador da conta.
      db.prepare("DELETE FROM statistics_completion_state WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_rhythm_item_names WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_rhythm_item_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_rhythm_source_events WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM statistics_coverage WHERE user_id = ?1").bind(userId),
      // Lote Fundador (0127): pedidos de Pix pela conta e pelos e-mails dela, envios e descadastros.
      // Antes de auth_identities, senão a subquery dos e-mails não acha nada.
      db
        .prepare(
          `DELETE FROM founder_pix_requests WHERE user_id = ?1 OR account_email IN (
         SELECT lower(email) FROM auth_identities WHERE user_id = ?1 AND email IS NOT NULL
         UNION SELECT lower(provider_uid) FROM auth_identities WHERE user_id = ?1 AND provider = 'password')`,
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM marketing_opt_outs WHERE email IN (
         SELECT lower(email) FROM auth_identities WHERE user_id = ?1 AND email IS NOT NULL
         UNION SELECT lower(provider_uid) FROM auth_identities WHERE user_id = ?1 AND provider = 'password')`,
        )
        .bind(userId),
      db.prepare("DELETE FROM founder_email_sends WHERE user_id = ?1").bind(userId),
      // 6) identidade / sessões / a conta
      db.prepare("DELETE FROM auth_identities WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId),
      db.prepare("DELETE FROM users WHERE id = ?1").bind(userId),
      // A cascade de uma conta membro remove seus tracks só aqui e dispara tombstones depois de
      // apagar a fonte própria. Limpar por último impede qualquer retenção do identificador.
      db.prepare("DELETE FROM reading_track_sync_versions WHERE owner_id = ?1").bind(userId),
      db.prepare("DELETE FROM reading_sync_receipts WHERE user_id = ?1").bind(userId),
      // O log de versões de cada ferramenta guarda owner_id sem FK para users, e os gatilhos acima
      // acabaram de gravar os tombstones das fontes apagadas. Quem ainda participava de uma fonte
      // descarta a réplica pela lista de fontes acessíveis, sem precisar desses tombstones.
      ...SYNC_VERSION_TABLES.map((table) => db.prepare(`DELETE FROM ${table} WHERE owner_id = ?1`).bind(userId)),
      // O orçamento do Assistente identifica a conta dentro do nome do recurso, sem FK.
      db.prepare("DELETE FROM assistant_budget_reservations WHERE resource = ?1").bind(`user_neurons:${userId}`),
      db.prepare("DELETE FROM assistant_budget WHERE resource = ?1").bind(`user_neurons:${userId}`),
    ]);

    await endSession(c, { clearCookie: expected === undefined }); // The batch already revoked all account sessions.
    return c.json(expected === undefined ? { ok: true } : { ok: true, deleted_user_id: userId });
  } finally {
    await release();
  }
});

// GET /export — baixa TUDO que é do usuário (LGPD), reusando as queries por user_id (§9).
/** GET /retired-data — a conta tem algo guardado nas ferramentas que saíram da interface na reforma
 *  de 2026-11? Só um sim ou não, para o aviso único do Hoje (ReformNotice). Não devolve conteúdo. */
authRoutes.get("/retired-data", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const row = await c.env.DB.prepare(
    `SELECT EXISTS(SELECT 1 FROM note_pages WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM finance_transactions WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM finance_subscriptions WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM reading_books WHERE user_id = ?1 AND deleted = 0)
         OR EXISTS(SELECT 1 FROM assistant_conversations WHERE user_id = ?1)
         OR EXISTS(SELECT 1 FROM sources WHERE user_id = ?1 AND type IN (SELECT value FROM json_each(?2))) AS has`,
  )
    .bind(userId, JSON.stringify([...RETIRED_SOURCE_TYPES]))
    .first<{ has: number }>();
  return c.json({ has: row?.has === 1 });
});

authRoutes.get("/export", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const db = c.env.DB;
  const q = (sql: string) => db.prepare(sql).bind(userId).all();

  const user = await fetchUser(db, userId);
  const themeClaims = await listThemeClaims(db, userId); // leitura pura no export (sem semear)
  const [
    categories,
    sources,
    items,
    notesRaw,
    eventsRaw,
    exceptionsRaw,
    completions,
    flags,
    suggestions,
    scenariosRaw,
    financeRaw,
    booksRaw,
    accountsRaw,
    txRaw,
    productMetrics,
    onboardingMetrics,
    assistantConversationsRaw,
    assistantMessagesRaw,
    rhythmDays,
    rhythmMilestones,
    rhythmState,
    readingTracks,
    readingDailyEntries,
  ] = await Promise.all([
    q("SELECT * FROM categories WHERE user_id = ?1"),
    q("SELECT * FROM sources WHERE user_id = ?1"),
    q("SELECT * FROM source_items WHERE user_id = ?1"),
    q("SELECT * FROM note_pages WHERE user_id = ?1"),
    q("SELECT * FROM agenda_events WHERE user_id = ?1"),
    q("SELECT * FROM agenda_exceptions WHERE user_id = ?1"),
    q("SELECT * FROM completion_log WHERE user_id = ?1"),
    q("SELECT * FROM item_flags WHERE user_id = ?1"),
    q("SELECT * FROM suggestions WHERE user_id = ?1"),
    q("SELECT * FROM scenarios WHERE user_id = ?1"),
    // O botão saiu de Ajustes em 2026-09-03; a ROTA ficou, e com ela o contrato de que o export
    // traz tudo o que é da pessoa. Tabela nova que fica de fora não some do export: some do
    // direito da pessoa de levar os próprios dados embora.
    q("SELECT * FROM finance_subscriptions WHERE user_id = ?1"),
    // 0051: os livros, as contas/cartões e as movimentações. Pelo mesmo motivo do de cima —
    // tabela nova fora do export não some do export, some do direito da pessoa de levar os
    // próprios dados embora.
    q("SELECT * FROM finance_books WHERE user_id = ?1"),
    q("SELECT * FROM finance_accounts WHERE user_id = ?1"),
    q("SELECT * FROM finance_transactions WHERE user_id = ?1"),
    q(
      "SELECT event, dedupe_hash, occurred_on, created_at FROM product_metric_events WHERE user_id = ?1 ORDER BY occurred_on, event",
    ),
    q("SELECT event, created_at FROM onboarding_metric_events WHERE user_id = ?1 ORDER BY created_at,event"),
    q("SELECT * FROM assistant_conversations WHERE user_id = ?1 ORDER BY updated_at,id"),
    q("SELECT * FROM assistant_messages WHERE user_id = ?1 ORDER BY conversation_id,position"),
    q("SELECT * FROM rhythm_day_recognitions WHERE user_id = ?1 ORDER BY source_id,local_date"),
    q("SELECT * FROM rhythm_milestones WHERE user_id = ?1 ORDER BY source_id,days"),
    q("SELECT * FROM rhythm_progress_state WHERE user_id = ?1 ORDER BY source_id"),
    q("SELECT * FROM reading_tracks WHERE user_id = ?1 ORDER BY created_at,id"),
    q("SELECT * FROM reading_daily_entries WHERE user_id = ?1 ORDER BY track_id,local_date"),
  ]);

  // Classe C (docs/ENCRYPTION.md): decifra título/corpo ANTES de o JSON sair do banco — sem
  // isto, a promessa "seus dados saem em JSON legível" (landing + /privacy) quebraria em
  // silêncio no instante em que a cifra ligasse (CONTENT_KEK). worker/lib/exportCrypto.ts é o
  // único lugar que sabe quais tabelas/colunas são Classe C; cobrir uma tabela nova nas próximas
  // fatias é uma entrada lá, não mais if/else aqui.
  const notes = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "note_pages",
    notesRaw.results as Record<string, unknown>[],
  );
  const events = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "agenda_events",
    eventsRaw.results as Record<string, unknown>[],
  );
  const exceptions = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "agenda_exceptions",
    exceptionsRaw.results as Record<string, unknown>[],
  );
  // 0023: sources.title, source_items (title+payload) e categories.name entraram na Classe C
  // nesta fatia — sem isto o export vazaria ciphertext bruto (title="" + title_enc="eutc1...")
  // no dia em que a cifra ligasse, quebrando em silêncio a mesma promessa que notes/events já cumprem.
  const decCategories = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "categories",
    categories.results as Record<string, unknown>[],
  );
  const decSourcesRaw = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "sources",
    sources.results as Record<string, unknown>[],
  );
  const decItems = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "source_items",
    items.results as Record<string, unknown>[],
  );
  const decScenarios = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "scenarios",
    scenariosRaw.results as Record<string, unknown>[],
  );
  const decFinance = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_subscriptions",
    financeRaw.results as Record<string, unknown>[],
  );
  const decBooks = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_books",
    booksRaw.results as Record<string, unknown>[],
  );
  const decAccounts = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_accounts",
    accountsRaw.results as Record<string, unknown>[],
  );
  const decTx = await decryptRowsForExport(
    db,
    c.env,
    userId,
    "finance_transactions",
    txRaw.results as Record<string, unknown>[],
  );

  // 0025 (migrations/0025_tasks_section_id.sql): sections[] de Tarefas trocou NOME por ID — o
  // rótulo (Classe C) sai pra `sections_label_enc`, fora de `config_json`. decryptRowsForExport
  // (acima) só sabe decifrar pares coluna-clara/coluna-cifrada e blobs de payload_json — não este
  // formato (mapa id→label decorando um array dentro de config_json). Sem este passo o export
  // mostraria só o id opaco em `config_json.sections`, quebrando a MESMA promessa de "dado legível"
  // que title/name já cumprem — decoram igual à API (GET /sources: decorateSectionsForClient).
  // SEM filtro por tipo, de propósito. A lista `tasks`/`planner` esquecia `timetable` e a grade
  // dentro de `cycle` — as duas têm `planner_conv = 1` (sources.ts, mesma condição que decide gravar
  // o sidecar) — e o export saía com a grade SEM `label`/`detail` e com `planner_text_enc` cru na
  // coluna, porque decryptRowsForExport só sabe pares coluna-clara/coluna-cifrada. Num export de
  // LGPD, dado ilegível é dado não entregue.
  // Os dois decoradores já retornam cedo quando a linha não foi convertida (`sections_conv !== 1`,
  // `planner_conv !== 1`), então rodar em toda fonte não custa consulta nenhuma — e é literalmente
  // o que GET /sources faz. Tipo novo com sidecar passa a funcionar sozinho; lista depende de
  // alguém lembrar, e já não lembrou.
  const decSources = await Promise.all(
    decSourcesRaw.map(async (row) => {
      let config: Record<string, unknown>;
      try {
        config = JSON.parse(row.config_json as string) as Record<string, unknown>;
      } catch {
        return row;
      }
      const decorated = await decorateSourceConfigForClient(
        db,
        c.env,
        "sources",
        row as unknown as SectionLabelsRow & PlannerTextRow,
        config,
      );
      // Mesmo pacto de decryptRowsForExport (`copy[f.enc] = null`): remontou o texto no config, a
      // coluna cifrada zera. A regra está escrita em tests/exportCrypto.test.ts — "o Worker some
      // com o title_enc; a pessoa não vê rastro de cifra" — e os dois sidecars escapavam dela,
      // viajando como base64 opaco ao lado do dado que eles já tinham virado.
      return {
        ...row,
        config_json: JSON.stringify(decorated),
        planner_text_enc: null,
        sections_label_enc: null,
      };
    }),
  );

  return c.json(
    {
      exported_at: new Date().toISOString(),
      user: user ? publicUser(user, themeClaims) : null,
      categories: decCategories,
      sources: decSources,
      items: decItems,
      notes,
      events,
      exceptions,
      completions: completions.results,
      flags: flags.results,
      suggestions: suggestions.results,
      scenarios: decScenarios,
      finance_subscriptions: decFinance,
      finance_books: decBooks,
      finance_accounts: decAccounts,
      finance_transactions: decTx,
      product_metrics: productMetrics.results,
      onboarding_metrics: onboardingMetrics.results,
      onboarding_actions: (
        await q(
          "SELECT event,occurred_on,created_at FROM onboarding_action_events WHERE user_id=?1 ORDER BY created_at,event",
        )
      ).results,
      onboarding_journey: (
        await q(
          "SELECT event,action_kind,created_at FROM onboarding_journey_events WHERE user_id=?1 ORDER BY created_at,event,action_kind",
        )
      ).results,
      assistant_conversations: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "assistant_conversations",
        assistantConversationsRaw.results,
      ),
      assistant_messages: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "assistant_messages",
        assistantMessagesRaw.results,
      ),
      ...(await exportAssistant(c.env, userId)),
      rhythm_day_recognitions: rhythmDays.results,
      rhythm_milestones: rhythmMilestones.results,
      rhythm_progress_state: rhythmState.results,
      streak_marks: (await q("SELECT * FROM streak_marks WHERE user_id=?1 ORDER BY local_date,source_key")).results,
      account_streak_state: (await q("SELECT * FROM account_streak_state WHERE user_id=?1")).results,
      streak_freezes: (await q("SELECT * FROM streak_freezes WHERE user_id=?1 ORDER BY local_date")).results,
      daily_missions: (await q("SELECT * FROM daily_missions WHERE user_id=?1 ORDER BY local_date,slot")).results,
      weekly_cards: (await q("SELECT * FROM weekly_cards WHERE user_id=?1 ORDER BY week_start")).results,
      duo_weeks: (await q("SELECT * FROM duo_weeks WHERE user_id=?1 ORDER BY week_start")).results,
      writing_days: (await q("SELECT * FROM writing_days WHERE user_id=?1 ORDER BY local_date")).results,
      account_milestones: (await q("SELECT * FROM account_milestones WHERE user_id=?1 ORDER BY days")).results,
      today_priorities: (await q("SELECT * FROM today_priorities WHERE user_id=?1 ORDER BY local_date")).results,
      finance_book_budgets: (
        await q("SELECT book_id,budgets_json,updated_at FROM finance_book_budgets WHERE user_id=?1")
      ).results,
      // Imagens do Caderno: metadados e o endereço de download (a mesma rota da página, com a sessão);
      // os bytes não entram no JSON para a exportação não estourar a memória do Worker.
      note_images: (
        (await q("SELECT id,page_id,mime,bytes,created_at FROM note_images WHERE user_id=?1 ORDER BY created_at"))
          .results as { id: string }[]
      ).map((row) => ({ ...row, download: `/api/writing/images/${row.id}` })),
      // Amizades: só o id e a data; o outro lado é de outra conta e não entra na exportação.
      premium_rewards: (await q("SELECT * FROM premium_rewards WHERE user_id=?1 ORDER BY granted_on")).results,
      share_requests: (
        await q(
          "SELECT id, source_id, created_at, expires_at FROM share_requests WHERE from_user=?1 ORDER BY created_at",
        )
      ).results,
      friendships: (await q("SELECT id, created_at FROM friendships WHERE user_a=?1 OR user_b=?1 ORDER BY created_at"))
        .results,
      statistics_coverage: (await q("SELECT * FROM statistics_coverage WHERE user_id=?1")).results,
      statistics_rhythm_item_names: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "statistics_rhythm_item_names",
        (await q("SELECT * FROM statistics_rhythm_item_names WHERE user_id=?1 ORDER BY recorded_at,id")).results,
      ),
      statistics_rhythm_item_events: (
        await q("SELECT * FROM statistics_rhythm_item_events WHERE user_id=?1 ORDER BY recorded_at,id")
      ).results,
      statistics_rhythm_source_events: (
        await q("SELECT * FROM statistics_rhythm_source_events WHERE user_id=?1 ORDER BY recorded_at,id")
      ).results,
      statistics_completion_state: (
        await q("SELECT * FROM statistics_completion_state WHERE user_id=?1 ORDER BY completed_at,source_key")
      ).results,
      reading_tracks: readingTracks.results,
      reading_daily_entries: readingDailyEntries.results,
      reading_books: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "reading_books",
        (await q("SELECT * FROM reading_books WHERE user_id=?1 AND deleted=0")).results,
      ),
      reading_shelves: await decryptRowsForExport(
        db,
        c.env,
        userId,
        "reading_shelves",
        (await q("SELECT * FROM reading_shelves WHERE user_id=?1 AND deleted=0 AND internal=0")).results,
      ),
      reading_shelf_books: (
        await q(
          "SELECT r.* FROM reading_shelf_books r JOIN reading_shelves s ON s.id=r.shelf_id WHERE s.user_id=?1 AND s.deleted=0",
        )
      ).results,
      reading_shelf_areas: (
        await q(
          "SELECT r.* FROM reading_shelf_areas r JOIN reading_shelves s ON s.id=r.shelf_id WHERE s.user_id=?1 AND s.deleted=0",
        )
      ).results,
      reading_sessions: (await q("SELECT * FROM reading_sessions WHERE user_id=?1")).results,
      reading_days: (await q("SELECT * FROM reading_days WHERE user_id=?1")).results,
      reading_queue: (await q("SELECT * FROM reading_queue WHERE user_id=?1")).results,
    },
    200,
    { "Content-Disposition": 'attachment; filename="eutimea-export.json"' },
  );
});

// --- CONFIRMAÇÃO DE E-MAIL -----------------------------------------------------------

// POST /verify/request — logado: (re)envia o link de confirmação. Sem binding EMAIL, loga no console.
authRoutes.post("/verify/request", async (c) => {
  const userId = await resolveUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const user = await fetchUser(c.env.DB, userId);
  if (!user?.email) return c.json({ error: "no_email" }, 422);
  if (user.email_verified_at != null) return c.json({ ok: true, already: true });
  await issueVerifyToken(c.env, userId, user.email, user.locale);
  return c.json({ ok: true });
});

// POST /verify/confirm {token} — público (o link do e-mail pode ser aberto deslogado). Marca o
// e-mail como confirmado. Consumo atômico do token (anti-TOCTOU), como no reset.
authRoutes.post("/verify/confirm", zValidator("json", verifyConfirmSchema), async (c) => {
  const { token } = c.req.valid("json");
  const row = await c.env.DB.prepare(
    "SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ?1 AND purpose = 'verify'",
  )
    .bind(await hashToken(token))
    .first<{ id: string; user_id: string; expires_at: number; used_at: number | null }>();
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
    return c.json({ error: "invalid_token" }, 422);
  }
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_token" }, 422);

  await c.env.DB.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?1").bind(row.user_id).run();
  return c.json({ ok: true });
});

// O código nasce no cadastro por senha. A mesma rota de confirmação por link fica acima para
// não invalidar e-mails antigos, mas não mistura os dois formatos para manter os contratos claros.
authRoutes.post("/verify/signup/confirm", zValidator("json", signupVerifyConfirmSchema), async (c) => {
  const { email, code } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();
  // Por e-mail, não por IP: trocar de IP não reabre os palpites. A tentativa é contada ANTES de
  // comparar o código, para que palpites em paralelo não passem todos pela checagem. Ao esgotar,
  // o código pendente é invalidado e a pessoa pede outro (o reenvio exige a senha).
  const codeRiskKey = await hashToken(`signup-code\n${normEmail}`);
  const attempt = await recordLoginFailure(c.env.DB, codeRiskKey, now);
  const ident = await c.env.DB.prepare(
    "SELECT user_id FROM auth_identities WHERE provider = 'password' AND provider_uid = ?1",
  )
    .bind(normEmail)
    .first<{ user_id: string }>();
  const burnCode = async () => {
    if (ident)
      await c.env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify_signup'")
        .bind(ident.user_id)
        .run();
  };
  if (attempt > SIGNUP_CODE_RISK_THRESHOLD) {
    await burnCode();
    return c.json({ error: "rate_limited" }, 429);
  }
  const row =
    ident &&
    (await c.env.DB.prepare(
      "SELECT id, expires_at, used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'verify_signup' AND token_hash = ?2",
    )
      .bind(ident.user_id, await hashAuthCode("verify_signup", ident.user_id, code))
      .first<{ id: string; expires_at: number; used_at: number | null }>());
  if (!ident || !row || row.used_at !== null || row.expires_at <= now) {
    if (attempt >= SIGNUP_CODE_RISK_THRESHOLD) await burnCode();
    return c.json({ error: "invalid_code" }, 422);
  }
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_code" }, 422);
  await c.env.DB.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?1")
    .bind(ident.user_id)
    .run();
  await c.env.DB.prepare("DELETE FROM auth_login_risk WHERE risk_key = ?1").bind(codeRiskKey).run();
  await startSession(c, ident.user_id);
  const user = await fetchUser(c.env.DB, ident.user_id);
  const claims = await claimAndListThemes(c.env.DB, ident.user_id, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

// --- DESBLOQUEIO POR CÓDIGO -----------------------------------------------------------
// Depois de ACCOUNT_LOCK_THRESHOLD senhas erradas, a entrada por senha pausa e o e-mail da conta
// recebe um código. Ele libera a conta e abre a sessão: quem tem o código provou a posse do
// endereço, a mesma garantia do reset de senha.

// POST /unlock/resend {email} — sempre 200. Só envia se a conta existe e está pausada.
authRoutes.post("/unlock/resend", zValidator("json", unlockRequestSchema), async (c) => {
  const normEmail = c.req.valid("json").email.trim().toLowerCase();
  const ident = await c.env.DB.prepare(
    `SELECT ai.user_id, u.locale
     FROM auth_identities ai JOIN users u ON u.id = ai.user_id
     WHERE ai.provider = 'password' AND ai.provider_uid = ?1`,
  )
    .bind(normEmail)
    .first<{ user_id: string; locale: string | null }>();
  if (ident && (await accountLocked(c.env.DB, await accountLockKey(normEmail), Date.now()))) {
    afterResponse(c, issueUnlockCode(c.env, ident.user_id, normEmail, ident.locale));
  }
  return c.json({ ok: true });
});

// POST /unlock/confirm {email, code} — mesmo contador de palpites do /verify/signup/confirm.
authRoutes.post("/unlock/confirm", zValidator("json", signupVerifyConfirmSchema), async (c) => {
  const { email, code } = c.req.valid("json");
  const normEmail = email.trim().toLowerCase();
  const now = Date.now();
  const codeRiskKey = await unlockCodeRiskKey(normEmail);
  const attempt = await recordLoginFailure(c.env.DB, codeRiskKey, now);
  const ident = await c.env.DB.prepare(
    "SELECT user_id FROM auth_identities WHERE provider = 'password' AND provider_uid = ?1",
  )
    .bind(normEmail)
    .first<{ user_id: string }>();
  const burnCode = async () => {
    if (ident)
      await c.env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ?1 AND purpose = 'login_unlock'")
        .bind(ident.user_id)
        .run();
  };
  if (attempt > SIGNUP_CODE_RISK_THRESHOLD) {
    await burnCode();
    return c.json({ error: "rate_limited" }, 429);
  }
  const row =
    ident &&
    (await c.env.DB.prepare(
      "SELECT id, expires_at, used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'login_unlock' AND token_hash = ?2",
    )
      .bind(ident.user_id, await hashAuthCode("login_unlock", ident.user_id, code))
      .first<{ id: string; expires_at: number; used_at: number | null }>());
  if (!ident || !row || row.used_at !== null || row.expires_at <= now) {
    if (attempt >= SIGNUP_CODE_RISK_THRESHOLD) await burnCode();
    return c.json({ error: "invalid_code" }, 422);
  }
  const consumed = await c.env.DB.prepare("UPDATE auth_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL")
    .bind(Date.now(), row.id)
    .run();
  if (consumed.meta.changes !== 1) return c.json({ error: "invalid_code" }, 422);
  const ip = c.req.header("CF-Connecting-IP");
  await c.env.DB.batch([
    // O código chegou no e-mail: vale também como confirmação de quem ainda não tinha confirmado.
    c.env.DB.prepare(
      "UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?1",
    ).bind(ident.user_id),
    c.env.DB.prepare("DELETE FROM auth_login_risk WHERE risk_key IN (?1, ?2, ?3)").bind(
      await accountLockKey(normEmail),
      codeRiskKey,
      await loginRiskKey(normEmail, ip),
    ),
  ]);
  await startSession(c, ident.user_id);
  const user = await fetchUser(c.env.DB, ident.user_id);
  const claims = await claimAndListThemes(c.env.DB, ident.user_id, user!.theme);
  return c.json({ user: publicUser(user!, claims) });
});

import { ANNUAL_TRIAL_DAYS } from "../../shared/pricing";
// Billing lives behind one entitlement boundary. Stripe is an input to this module, never an
// authorization source exposed to routes or the browser.

import type { Env } from "../env";
import { acquireBillingLock, BillingConflict } from "./billingLifecycle";
import { PLAN_KEY, featureMap, hasPlan, type FeatureMap } from "./entitlements";
import { ensurePriceCountry } from "./priceCountry";
import { normalizeCountry, priceForCountry, tablePrice } from "../../shared/pricing";

export type ProductPlanStatus =
  | "free"
  | "active"
  | "trialing"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "incomplete_expired"
  | "unpaid"
  | "paused"
  | "expired";

// A chave da linha do plano mora em ./entitlements.ts — este módulo é dono da STRIPE, não da
// autorização. Escrever a linha continua sendo daqui; decidir quem pode o quê, não.
const ENTITLEMENT = PLAN_KEY;
const ACCESS_STATUSES = new Set(["active", "trialing"]);
/** Conversas do Assistente por mês no Free (#68). Sem configuração, zero: só assinante usa. */
export function assistantTrialLimit(env: Pick<Env, "ASSISTANT_FREE_TRIAL_USES">) {
  const value = Number(env.ASSISTANT_FREE_TRIAL_USES ?? 0);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, 1000) : 0;
}

/** O mês da cota é o do calendário em UTC: vira para todos no mesmo instante, sem depender do
 *  fuso da conta. `reset_at` é o primeiro instante do mês seguinte. */
export function assistantQuotaPeriod(date = new Date()) {
  const period = date.toISOString().slice(0, 7);
  const reset = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString();
  return { period, reset_at: reset };
}

export type AssistantFreeQuota = {
  limit: number;
  used: number;
  remaining: number;
  reset_at: string;
  conversations: string[];
};

export type AssistantAccessStatus = {
  /** Pode abrir conversa nova agora: assinante ou Free com cota no mês. */
  access: boolean;
  entitlement: boolean;
  trial_remaining: number;
  /** Só no Free: a cota do mês e as conversas que já contam nela (essas seguem abertas). */
  quota: AssistantFreeQuota | null;
  onboarding_complete: boolean;
  /** O gate de e-mail confirmado vive no servidor (worker/middleware/requireVerifiedEmail.ts) e é
   *  ele quem barra. Este campo existe só para a tela conseguir EXPLICAR o que falta em vez de
   *  deixar a pessoa escrever a mensagem inteira e bater num 403 — mesma consulta, sem rota nova. */
  email_verified: boolean;
};

async function freeQuota(db: D1Database, userId: string, limit: number): Promise<AssistantFreeQuota> {
  const { period, reset_at } = assistantQuotaPeriod();
  const rows = await db
    .prepare(
      "SELECT conversation_id FROM assistant_free_conversations WHERE user_id=?1 AND period=?2 ORDER BY created_at",
    )
    .bind(userId, period)
    .all<{ conversation_id: string }>();
  const conversations = rows.results.map((row) => row.conversation_id);
  return {
    limit,
    used: conversations.length,
    remaining: Math.max(0, limit - conversations.length),
    reset_at,
    conversations,
  };
}

export async function assistantAccessStatus(
  db: D1Database,
  userId: string,
  trialLimit = 0,
): Promise<AssistantAccessStatus> {
  const [entitled, onboarding, user] = await Promise.all([
    // "esta conta tem direito ao Assistente?" — a pergunta é por FEATURE, não pela chave da linha.
    hasPlan(db, userId),
    db.prepare("SELECT 1 FROM assistant_onboarding WHERE user_id = ?1").bind(userId).first(),
    db
      .prepare("SELECT email_verified_at FROM users WHERE id = ?1")
      .bind(userId)
      .first<{ email_verified_at: string | null }>(),
  ]);
  const quota = entitled ? null : await freeQuota(db, userId, trialLimit);
  return {
    access: entitled || (quota?.remaining ?? 0) > 0,
    entitlement: entitled,
    trial_remaining: quota?.remaining ?? 0,
    quota,
    onboarding_complete: !!onboarding,
    email_verified: !!user?.email_verified_at,
  };
}

/** Grava a conversa na cota do mês se ainda couber. A condição e a escrita vão na mesma instrução,
 *  então dois pedidos simultâneos não passam do limite. */
export function prepareAssistantFreeConversation(
  db: D1Database,
  userId: string,
  conversationId: string,
  limit: number,
) {
  const { period } = assistantQuotaPeriod();
  return db
    .prepare(
      `INSERT OR IGNORE INTO assistant_free_conversations(user_id,period,conversation_id)
    SELECT ?1,?2,?3 WHERE (SELECT COUNT(*) FROM assistant_free_conversations WHERE user_id=?1 AND period=?2)<?4`,
    )
    .bind(userId, period, conversationId, limit);
}

export type AssistantConversationAccess = { allowed: true } | { allowed: false; reset_at: string };

/** Pode conversar nesta conversa? Assinante sempre. No Free, a conversa já contada no mês segue
 *  aberta; uma de mês anterior entra na cota se ainda houver espaço. Nenhuma mensagem conta. */
export async function assistantConversationAccess(
  env: Pick<Env, "DB" | "ASSISTANT_FREE_TRIAL_USES">,
  userId: string,
  conversationId: string,
): Promise<AssistantConversationAccess> {
  if (await hasPlan(env.DB, userId)) return { allowed: true };
  const limit = assistantTrialLimit(env);
  if (limit > 0) await prepareAssistantFreeConversation(env.DB, userId, conversationId, limit).run();
  const { period, reset_at } = assistantQuotaPeriod();
  const counted = await env.DB.prepare(
    "SELECT 1 FROM assistant_free_conversations WHERE user_id=?1 AND period=?2 AND conversation_id=?3",
  )
    .bind(userId, period, conversationId)
    .first();
  return counted ? { allowed: true } : { allowed: false, reset_at };
}

/** O erro estruturado do limite: a tela mostra o upgrade só neste momento. */
export function assistantQuotaExceeded(reset_at: string) {
  return { error: "quota_exceeded", reset_at } as const;
}

/** O direito vigente da conta, com a validade quando ela existe (Pix compra dias; cartão fica sem
 *  data enquanto a assinatura estiver de pé). */
async function activeEntitlement(
  db: D1Database,
  userId: string,
): Promise<{ expires_at: string | null; source: string | null } | null> {
  return db
    .prepare(
      "SELECT expires_at, source FROM entitlements WHERE user_id = ?1 AND key = ?2 AND (expires_at IS NULL OR expires_at > datetime('now'))",
    )
    .bind(userId, ENTITLEMENT)
    .first<{ expires_at: string | null; source: string | null }>();
}

export async function billingStatus(
  db: D1Database,
  userId: string,
  prices?: Partial<Env>,
): Promise<{
  status: ProductPlanStatus;
  entitlement: "assistant" | null;
  cancel_at_period_end: boolean;
  current_period_end: string | null;
  provider: "stripe" | "app_store" | "play_store" | null;
  cycle: BillingCycle | null;
  features: FeatureMap;
  trial_days: number;
  lifetime: boolean;
  lifetime_until: string | null;
}> {
  const [row, entitlement, nativeRow, features] = await Promise.all([
    db
      .prepare(
        "SELECT status, cancel_at_period_end, current_period_end, stripe_subscription_id, stripe_price_id FROM billing_subscriptions WHERE user_id = ?1",
      )
      .bind(userId)
      .first<{
        status: ProductPlanStatus;
        cancel_at_period_end: number;
        current_period_end: string | null;
        stripe_subscription_id: string | null;
        stripe_price_id: string | null;
      }>(),
    activeEntitlement(db, userId),
    db
      .prepare(
        "SELECT expires_at,store,(status='active' AND datetime(expires_at) > datetime('now')) AS current FROM native_subscriptions WHERE user_id=?1",
      )
      .bind(userId)
      .first<{ expires_at: string | null; store: string | null; current: number }>(),
    // ADITIVO: o campo novo diz o que o plano abre HOJE. `entitlement` fica como está pra não
    // quebrar cliente antigo em cache — ele responde "assistant" desde o lançamento.
    featureMap(db, userId),
  ]);
  // A linha de `billing_subscriptions` nasce no CLIQUE de assinar (é onde o customer da Stripe é
  // guardado), não no pagamento. Ler o status dela direto fazia quem ABRIU o Checkout e desistiu
  // aparecer como "incomplete" — e Ajustes trocava "Assinar" por "Gerenciar plano" numa conta que
  // nunca pagou nada. Sem assinatura, o plano é o que o DIREITO diz: Pix pago vale "active" (e a
  // validade dele é a data que aparece), e o resto é grátis.
  const native = nativeRow?.current === 1 ? nativeRow : null;
  // Assinatura da loja que venceu: a tela diz "expirada" e mostra a data, sem devolver o plano.
  const nativeExpired = nativeRow && !native ? nativeRow : null;
  const stripeLive = !!row?.stripe_subscription_id;
  const stripeCurrent = stripeLive && ["active", "trialing"].includes(row!.status);
  // Vitalício vigente (compra única ou Lote Fundador, `founder_*`): vale acima de uma assinatura
  // Stripe que já morreu. Sem isso, quem assinou, cancelou e depois ficou vitalício via
  // "Assinatura encerrada" e o convite para assinar de novo.
  const lifetime = entitlement?.source === "billing_lifetime" && entitlement.expires_at === null;
  const subscribed = stripeLive && !(lifetime && !stripeCurrent);
  return {
    status: stripeCurrent
      ? row!.status
      : native
        ? "active"
        : subscribed
          ? row!.status
          : entitlement
            ? "active"
            : nativeExpired
              ? "expired"
              : "free",
    entitlement: entitlement || native ? "assistant" : null,
    cancel_at_period_end: subscribed && row!.cancel_at_period_end === 1,
    current_period_end:
      (stripeCurrent
        ? row!.current_period_end
        : (native?.expires_at ??
          (subscribed ? row!.current_period_end : (entitlement?.expires_at ?? nativeExpired?.expires_at)))) ?? null,
    provider: stripeCurrent
      ? "stripe"
      : native?.store === "app_store" || native?.store === "play_store"
        ? native.store
        : subscribed
          ? "stripe"
          : !entitlement && (nativeExpired?.store === "app_store" || nativeExpired?.store === "play_store")
            ? nativeExpired.store
            : null,
    // Existing/unknown price IDs must not acquire a guessed cycle from the account's region.
    cycle: subscribed && !(!stripeCurrent && native) ? subscriptionCycle(row!.stripe_price_id, prices) : null,
    features,
    // Teste só para quem nunca assinou por nenhum caminho e não tem direito vigente.
    trial_days: !stripeLive && !nativeRow && !entitlement ? ANNUAL_TRIAL_DAYS : 0,
    lifetime,
    // A oferta antiga de vitalício (3× o anual) saiu de vez; o campo fica para clientes antigos.
    lifetime_until: null,
  };
}

function stripeConfigured(env: Env): env is Env & { STRIPE_SECRET_KEY: string } {
  return !!env.STRIPE_SECRET_KEY;
}

function form(data: Record<string, string | number | boolean | undefined>): string {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(data)) if (value !== undefined) out.set(key, String(value));
  return out.toString();
}

async function stripePost<T>(
  env: Env,
  path: string,
  data: Record<string, string | number | boolean | undefined>,
  idempotencyKey?: string,
): Promise<T> {
  if (!stripeConfigured(env)) throw new Error("stripe_not_configured");
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "content-type": "application/x-www-form-urlencoded",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: form(data),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`stripe_${res.status}`);
  return res.json() as Promise<T>;
}

/** A Stripe pode entregar eventos fora de ordem. Antes de refletir uma assinatura, lemos o estado
 * canônico dela; 404 equivale a uma assinatura já removida. */
async function stripeSubscriptionNow(env: Env, subscriptionId: string): Promise<StripeSubscription | null> {
  if (!stripeConfigured(env)) return null;
  const res = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`stripe_${res.status}`);
  return res.json() as Promise<StripeSubscription>;
}

type StripeCustomer = { id: string };
type StripeSession = { id: string; url: string | null; status: "open" | "complete" | "expired" };
export type BillingCycle = "monthly" | "annual";
export type CheckoutReturnTo = "onboarding" | "settings";

export function checkoutReturnUrls(
  base: string,
  returnTo?: CheckoutReturnTo,
): { success_url: string; cancel_url: string } {
  const origin = base.replace(/\/$/, "");
  // The introduction no longer sells: an older client asking for "onboarding" returns to Settings.
  if (returnTo === "settings" || returnTo === "onboarding")
    return {
      success_url: `${origin}/settings?checkout=success#settings-plan`,
      cancel_url: `${origin}/settings?checkout=cancel#settings-plan`,
    };
  return { success_url: `${origin}/assistant?checkout=success`, cancel_url: `${origin}/assistant?checkout=cancel` };
}

function subscriptionCycle(priceId: string | null, prices?: Partial<Env>): BillingCycle | null {
  if (!priceId) return null;
  if (!prices) return tablePrice(priceId)?.cycle ?? null;
  const monthly = [
    prices.STRIPE_ASSISTANT_PRICE_ID,
    prices.STRIPE_ASSISTANT_MONTHLY_PRICE_ID,
    prices.STRIPE_ASSISTANT_GBP_MONTHLY_PRICE_ID,
    prices.STRIPE_ASSISTANT_EUR_MONTHLY_PRICE_ID,
    prices.STRIPE_ASSISTANT_USD_MONTHLY_PRICE_ID,
  ];
  const annual = [
    prices.STRIPE_ASSISTANT_ANNUAL_PRICE_ID,
    prices.STRIPE_ASSISTANT_GBP_ANNUAL_PRICE_ID,
    prices.STRIPE_ASSISTANT_EUR_ANNUAL_PRICE_ID,
    prices.STRIPE_ASSISTANT_USD_ANNUAL_PRICE_ID,
  ];
  return (
    tablePrice(priceId)?.cycle ?? (monthly.includes(priceId) ? "monthly" : annual.includes(priceId) ? "annual" : null)
  );
}

async function customerFor(env: Env, userId: string): Promise<string> {
  const existing = await env.DB.prepare("SELECT stripe_customer_id FROM billing_subscriptions WHERE user_id = ?1")
    .bind(userId)
    .first<{ stripe_customer_id: string }>();
  if (existing) return existing.stripe_customer_id;
  const identity = await env.DB.prepare(
    "SELECT email FROM auth_identities WHERE user_id = ?1 AND email IS NOT NULL ORDER BY created_at LIMIT 1",
  )
    .bind(userId)
    .first<{ email: string | null }>();
  const customer = await stripePost<StripeCustomer>(
    env,
    "/customers",
    {
      email: identity?.email ?? undefined,
      "metadata[eutimea_user_id]": userId,
    },
    `eutimea-customer-${userId}`,
  );
  await env.DB.prepare(
    `INSERT INTO billing_subscriptions (user_id, stripe_customer_id) VALUES (?1, ?2)
     ON CONFLICT(user_id) DO UPDATE SET stripe_customer_id = excluded.stripe_customer_id, updated_at = datetime('now')`,
  )
    .bind(userId, customer.id)
    .run();
  return customer.id;
}

export async function createCheckout(
  env: Env,
  userId: string,
  cycle: BillingCycle,
  returnTo?: CheckoutReturnTo,
  ip: string | null = null,
): Promise<string> {
  const release = await acquireBillingLock(env.DB, userId);
  try {
    const lifecycle = await env.DB.prepare(
      "SELECT deleting,checkout_key,checkout_body,checkout_id FROM billing_lifecycle WHERE user_id=?1",
    )
      .bind(userId)
      .first<{
        deleting: number;
        checkout_key: string | null;
        checkout_body: string | null;
        checkout_id: string | null;
      }>();
    if (lifecycle?.deleting) throw new BillingConflict("account_deletion_pending");
    const existing = await env.DB.prepare(
      "SELECT stripe_subscription_id,status FROM billing_subscriptions WHERE user_id=?1",
    )
      .bind(userId)
      .first<{ stripe_subscription_id: string | null; status: string }>();
    if (existing?.stripe_subscription_id && !["canceled", "incomplete_expired"].includes(existing.status))
      throw new BillingConflict("subscription_exists");
    const native = await env.DB.prepare(
      "SELECT 1 FROM native_subscriptions WHERE user_id=?1 AND status='active' AND datetime(expires_at) > datetime('now')",
    )
      .bind(userId)
      .first();
    if (native) throw new BillingConflict("subscription_exists");
    // O Checkout abre no preço do país da conta, o mesmo que a tela mostrou. O cartão pode ser de
    // outro país: o webhook corrige a faixa depois (reconcileCardCountry).
    const price = await ensurePriceCountry(env, userId, ip);
    const priceId = cycle === "monthly" ? price.monthly_price_id : price.annual_price_id;
    const customer = await customerFor(env, userId);
    const subscriptions = await stripeGet<{ data: Array<{ status: string }>; has_more: boolean }>(
      env,
      `/subscriptions?customer=${encodeURIComponent(customer)}&status=all&limit=100`,
    );
    if (
      subscriptions.has_more ||
      subscriptions.data.some((s) => !["canceled", "incomplete_expired"].includes(s.status))
    )
      throw new BillingConflict("subscription_exists");
    const returnUrls = checkoutReturnUrls(env.APP_URL ?? "http://localhost:8787", returnTo);
    const body = {
      customer,
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": 1,
      client_reference_id: userId,
      // Leave room for network and recovery calls above Stripe's 30-minute minimum.
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      ...returnUrls,
      "subscription_data[metadata][eutimea_user_id]": userId,
      // Primeira assinatura anual: 7 dias antes da primeira cobrança.
      ...(cycle === "annual" && !existing?.stripe_subscription_id
        ? { "subscription_data[trial_period_days]": ANNUAL_TRIAL_DAYS }
        : {}),
    };
    // After a timeout, replay exactly the original payload/key before considering another plan.
    // Stripe may have created the session even though we never received its response.
    if (lifecycle?.checkout_key && lifecycle.checkout_body) {
      const previousBody = JSON.parse(lifecycle.checkout_body) as typeof body;
      // A persisted expiry bounds recovery even after Stripe prunes its idempotency keys.
      const expiredAttempt =
        !lifecycle.checkout_id && previousBody.expires_at && previousBody.expires_at <= Date.now() / 1000;
      const previous: StripeSession = expiredAttempt
        ? { id: "", url: null, status: "expired" }
        : lifecycle.checkout_id
          ? await stripeGet<StripeSession>(env, `/checkout/sessions/${encodeURIComponent(lifecycle.checkout_id)}`)
          : await stripePost<StripeSession>(env, "/checkout/sessions", previousBody, lifecycle.checkout_key);
      if (previous.status === "complete" && !["canceled", "incomplete_expired"].includes(existing?.status ?? ""))
        throw new BillingConflict("subscription_pending");
      if (previous.status === "open") {
        if (
          previousBody["line_items[0][price]"] === priceId &&
          previousBody.success_url === returnUrls.success_url &&
          previousBody.cancel_url === returnUrls.cancel_url &&
          previous.url
        )
          return previous.url;
        await stripePost(env, `/checkout/sessions/${encodeURIComponent(previous.id)}/expire`, {});
      }
    }
    const key = `checkout-${crypto.randomUUID()}`;
    await env.DB.prepare(
      "UPDATE billing_lifecycle SET checkout_key=?2,checkout_body=?3,checkout_id=NULL WHERE user_id=?1",
    )
      .bind(userId, key, JSON.stringify(body))
      .run();
    const session = await stripePost<StripeSession>(env, "/checkout/sessions", body, key);
    if (!session.url) throw new Error("stripe_checkout_missing_url");
    await env.DB.prepare("UPDATE billing_lifecycle SET checkout_id=?2 WHERE user_id=?1").bind(userId, session.id).run();
    return session.url;
  } finally {
    await release();
  }
}

async function stripeGet<T>(env: Env, path: string): Promise<T> {
  if (!stripeConfigured(env)) throw new Error("stripe_not_configured");
  const response = await fetch(`https://api.stripe.com/v1${path}`, {
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`stripe_${response.status}`);
  return response.json() as Promise<T>;
}

export async function createPortal(env: Env, userId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT stripe_customer_id FROM billing_subscriptions WHERE user_id = ?1")
    .bind(userId)
    .first<{ stripe_customer_id: string }>();
  if (!row) return null;
  const base = (env.APP_URL ?? "http://localhost:8787").replace(/\/$/, "");
  const session = await stripePost<StripeSession>(env, "/billing_portal/sessions", {
    customer: row.stripe_customer_id,
    return_url: `${base}/settings`,
  });
  return session.url;
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyStripeSignature(
  secret: string | undefined,
  body: string,
  header: string | undefined,
): Promise<boolean> {
  if (!secret || !header) return false;
  const fields = header.split(",").reduce<Record<string, string[]>>((acc, part) => {
    const [key, value] = part.split("=", 2);
    if (key && value) (acc[key] ??= []).push(value);
    return acc;
  }, {});
  const timestamp = fields.t?.[0];
  if (!timestamp || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`)));
  return (fields.v1 ?? []).some((candidate) => sameHex(expected, candidate));
}

interface StripeSubscription {
  id: string;
  customer: string;
  status: ProductPlanStatus;
  current_period_end?: number;
  cancel_at_period_end?: boolean;
  items?: { data?: Array<{ price?: { id?: string }; current_period_end?: number }> };
  metadata?: { eutimea_user_id?: string };
}

/** A Stripe MOVEU `current_period_end` do objeto Subscription para cada item na versão de API
 * "Basil" (2025-03-31): uma conta criada depois disso devolve o campo só dentro de items, e ler
 * apenas o topo faz a data de renovação sumir de Ajustes sem nenhum erro no caminho. Lemos os
 * dois — o topo (contas em versão antiga) e o item (Basil em diante). */
function periodEndOf(subscription: StripeSubscription): string | null {
  const seconds = subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end;
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

interface StripeCheckoutSession {
  customer?: string;
  payment_status?: string;
  client_reference_id?: string;
  metadata?: { eutimea_user_id?: string; eutimea_access_days?: string; eutimea_lifetime?: string };
}

/** Vitalício pago: direito sem data e com origem própria, para o cancelamento de uma assinatura
 *  antiga (que apaga só `source='billing'`) nunca levar o plano de quem pagou uma vez. */
async function grantLifetimeEntitlement(db: D1Database, session: StripeCheckoutSession): Promise<void> {
  if (session.payment_status !== "paid" || session.metadata?.eutimea_lifetime !== "1") return;
  const userId = session.metadata?.eutimea_user_id ?? session.client_reference_id;
  if (!userId || !(await db.prepare("SELECT id FROM users WHERE id=?1").bind(userId).first())) return;
  await db
    .prepare(
      `INSERT INTO entitlements (id, user_id, key, source, expires_at) VALUES (?1, ?2, ?3, 'billing_lifetime', NULL)
     ON CONFLICT(user_id, key) DO UPDATE SET expires_at = NULL, source = 'billing_lifetime'`,
    )
    .bind(crypto.randomUUID(), userId, ENTITLEMENT)
    .run();
}

/** Pix compra DIAS. Quem paga de novo antes de vencer soma em cima do que resta — sobrescrever
 *  com "hoje + 31" cobrava o mês e apagava os dias que a pessoa ainda tinha. E um direito SEM data
 *  (cartão ativo, cortesia) nunca é rebaixado para um prazo por causa de uma compra avulsa — e
 *  mantém a ORIGEM, senão o Pix sequestraria a linha e o cancelamento do cartão (que apaga só
 *  `source='billing'`) deixaria acesso permanente de graça. */
async function grantPixEntitlement(db: D1Database, session: StripeCheckoutSession): Promise<void> {
  if (session.payment_status !== "paid") return;
  const userId = session.metadata?.eutimea_user_id ?? session.client_reference_id;
  const days = Number(session.metadata?.eutimea_access_days);
  if (!userId || (days !== 31 && days !== 366)) return;
  if (!(await db.prepare("SELECT id FROM users WHERE id=?1").bind(userId).first())) return;
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  await db
    .prepare(
      `INSERT INTO entitlements (id, user_id, key, source, expires_at) VALUES (?1, ?2, ?3, 'billing_pix', ?4)
     ON CONFLICT(user_id, key) DO UPDATE SET
       expires_at = CASE
         WHEN entitlements.source = 'admin' THEN entitlements.expires_at
         WHEN entitlements.expires_at IS NULL THEN NULL
         WHEN entitlements.expires_at > datetime('now') THEN datetime(entitlements.expires_at, ?5)
         ELSE excluded.expires_at END,
       source = CASE WHEN entitlements.source = 'admin' OR entitlements.expires_at IS NULL
         THEN entitlements.source ELSE excluded.source END`,
    )
    .bind(crypto.randomUUID(), userId, ENTITLEMENT, expiresAt, `+${days} days`)
    .run();
}

type StripeSubscriptionWithCard = {
  default_payment_method?: { card?: { country?: string | null } | null } | string | null;
  items?: { data?: Array<{ id?: string; price?: { id?: string } }> };
};

/** No Checkout, o país do cartão decide a faixa. A Stripe fixa o price antes de saber o cartão, então
 *  conferimos na primeira vez que a assinatura fica ativa: mesma moeda, outra faixa → troca o price
 *  a partir da próxima cobrança, sem rateio; outra moeda → a Stripe não troca moeda de assinatura,
 *  então fica registrado (`card_country`) para revisão manual. Prices antigos de 5/45 ficam como estão. */
async function reconcileCardCountry(env: Env, userId: string, subscriptionId: string): Promise<void> {
  if (!stripeConfigured(env)) return;
  const known = await env.DB.prepare("SELECT card_country FROM billing_subscriptions WHERE user_id=?1")
    .bind(userId)
    .first<{ card_country: string | null }>();
  if (known?.card_country) return;
  try {
    const full = await stripeGet<StripeSubscriptionWithCard>(
      env,
      `/subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=default_payment_method`,
    );
    const method = typeof full.default_payment_method === "object" ? full.default_payment_method : null;
    const card = normalizeCountry(method?.card?.country);
    if (!card) return;
    await env.DB.prepare("UPDATE billing_subscriptions SET card_country=?2 WHERE user_id=?1").bind(userId, card).run();
    const item = full.items?.data?.[0];
    const current = tablePrice(item?.price?.id);
    if (!current || !item?.id) return;
    const target = priceForCountry(card);
    const targetId = current.cycle === "annual" ? target.annual_price_id : target.monthly_price_id;
    if (targetId === item.price?.id) return;
    if (target.currency !== current.currency) {
      console.warn("billing_card_country_currency", JSON.stringify({ from: current.currency, to: target.currency }));
      return;
    }
    await stripePost(
      env,
      `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        "items[0][id]": item.id,
        "items[0][price]": targetId,
        proration_behavior: "none",
      },
      `card-country-${subscriptionId}`,
    );
    await env.DB.prepare("UPDATE users SET price_country=?2 WHERE id=?1").bind(userId, card).run();
  } catch (error) {
    // A assinatura já vale; a faixa do cartão é ajuste de preço e não pode derrubar o webhook.
    console.error("billing_card_country_failed", error instanceof Error ? error.message : "unknown");
  }
}

export async function applyStripeEvent(
  env: Env,
  event: { id: string; type: string; data: { object: StripeSubscription | StripeCheckoutSession } },
): Promise<boolean> {
  const db = env.DB;
  const mark = await db
    .prepare("INSERT OR IGNORE INTO billing_webhook_events (stripe_event_id) VALUES (?1)")
    .bind(event.id)
    .run();
  if ((mark.meta.changes ?? 0) === 0) return false;
  try {
    // Pix é método de notificação ATRASADA na Stripe: quem fecha a aba do Checkout e paga o QR
    // depois recebe `checkout.session.completed` com payment_status "unpaid", e a confirmação real
    // chega só em `checkout.session.async_payment_succeeded`. Tratar só o primeiro é a diferença
    // entre a pessoa pagar e receber acesso, ou pagar e ficar trancada para sempre.
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      await grantLifetimeEntitlement(db, event.data.object as StripeCheckoutSession);
      await grantPixEntitlement(db, event.data.object as StripeCheckoutSession);
      return true;
    }
    if (!event.type.startsWith("customer.subscription.")) return true;
    const received = event.data.object as StripeSubscription;
    const current = await stripeSubscriptionNow(env, received.id);
    const subscription = current ?? (stripeConfigured(env) ? { ...received, status: "canceled" as const } : received);
    const found = await db
      .prepare("SELECT user_id FROM billing_subscriptions WHERE stripe_customer_id = ?1")
      .bind(subscription.customer)
      .first<{ user_id: string }>();
    const userId = found?.user_id ?? subscription.metadata?.eutimea_user_id;
    if (!userId) return true; // evento válido, mas não pertence a uma compra eutimea conhecida.
    if (!(await db.prepare("SELECT id FROM users WHERE id=?1").bind(userId).first())) return true;
    const release = await acquireBillingLock(db, userId);
    try {
      const lifecycle = await db
        .prepare("SELECT deleting FROM billing_lifecycle WHERE user_id=?1")
        .bind(userId)
        .first<{ deleting: number }>();
      if (lifecycle?.deleting) return true;
      const previous = await db
        .prepare("SELECT stripe_subscription_id FROM billing_subscriptions WHERE user_id=?1")
        .bind(userId)
        .first<{ stripe_subscription_id: string | null }>();
      if (
        previous?.stripe_subscription_id &&
        previous.stripe_subscription_id !== subscription.id &&
        ["canceled", "incomplete_expired"].includes(subscription.status)
      )
        return true;
      const periodEnd = periodEndOf(subscription);
      const priceId = subscription.items?.data?.[0]?.price?.id ?? null;
      await db.batch([
        db
          .prepare(
            `INSERT INTO billing_subscriptions (user_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, status, current_period_end, cancel_at_period_end)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(user_id) DO UPDATE SET stripe_customer_id=excluded.stripe_customer_id, stripe_subscription_id=excluded.stripe_subscription_id,
           stripe_price_id=excluded.stripe_price_id, status=excluded.status, current_period_end=excluded.current_period_end,
           cancel_at_period_end=excluded.cancel_at_period_end, updated_at=datetime('now')`,
          )
          .bind(
            userId,
            subscription.customer,
            subscription.id,
            priceId,
            subscription.status,
            periodEnd,
            subscription.cancel_at_period_end ? 1 : 0,
          ),
        ACCESS_STATUSES.has(subscription.status)
          ? db
              .prepare(
                `INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, ?3, 'billing')
           ON CONFLICT(user_id, key) DO UPDATE SET
             expires_at = CASE WHEN entitlements.source = 'admin' THEN entitlements.expires_at ELSE NULL END,
             source = CASE WHEN entitlements.source IN ('admin', 'billing_lifetime') THEN entitlements.source ELSE 'billing' END`,
              )
              .bind(crypto.randomUUID(), userId, ENTITLEMENT)
          : db
              .prepare("DELETE FROM entitlements WHERE user_id = ?1 AND key = ?2 AND source = 'billing'")
              .bind(userId, ENTITLEMENT),
      ]);
      if (ACCESS_STATUSES.has(subscription.status)) await reconcileCardCountry(env, userId, subscription.id);
      return true;
    } finally {
      await release();
    }
  } catch (error) {
    // Stripe só reenvia eventos que não receberam 2xx. Não deixamos um erro transitório virar
    // uma deduplicação permanente antes que a mudança de assinatura tenha sido aplicada.
    await db.prepare("DELETE FROM billing_webhook_events WHERE stripe_event_id = ?1").bind(event.id).run();
    throw error;
  }
}

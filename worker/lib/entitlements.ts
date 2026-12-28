// worker/lib/entitlements.ts — A FONTE ÚNICA DE "esta conta pode?" (2026-09-03).
//
// O problema que este módulo resolve: o Assistente foi a primeira coisa paga do eutimea, e por
// isso a checagem de acesso do produto inteiro tinha virado, literalmente, `hasEntitlement(db,
// userId, "ai:assistant")`. Enquanto só existia um recurso pago, dava na mesma. A partir do
// momento em que o MESMO plano passa a dar Assistente, Financeiro e temas Premium, perguntar "essa
// conta tem ai:assistant?" pra decidir se ela abre o Financeiro é acoplar duas coisas que só por
// acidente andam juntas — e é o tipo de acoplamento que ninguém desfaz depois.
//
// A separação é: existe UM PLANO, e o plano CONCEDE features. Ninguém fora daqui pergunta pela
// chave.
//
// SOBRE O NOME DA CHAVE. `ai:assistant` é o nome HISTÓRICO da linha que a Stripe grava desde o
// lançamento do Assistente, e ele fica. Renomear significaria migration de backfill mais escrita
// dupla no webhook de cartão E no caminho do Pix — três pontos de risco dentro de billing, em
// troca de estética. A linha é o PLANO; o nome dela é uma cicatriz documentada. A tabela
// `entitlements` (0001) já foi desenhada pra isso: a coluna `key` é livre e o próprio comentário
// do schema previa 'plan:paid' e 'theme:aurora'.
//
// COMO VENDER UMA FEATURE AVULSA no futuro, sem tocar em billing: gravar uma linha
// `feature:<nome>` pra conta. `hasFeature` já aceita — plano OU direito explícito.

import type { Env } from "../env";

/** A linha que representa O PLANO. Nome histórico (ver o cabeçalho) — não é "o Assistente". */
export const PLAN_KEY = "ai:assistant";

/** O que o Premium concede hoje. Crescer aqui é aditivo: nenhuma linha do banco muda. */
export const PREMIUM_FEATURES = ["assistant", "finance", "themes", "statistics"] as const;
export type PremiumFeature = (typeof PREMIUM_FEATURES)[number];

/** Direito explícito por feature — o caminho de venda avulsa/cortesia, sem passar pelo plano. */
export const featureKey = (feature: PremiumFeature): string => `feature:${feature}`;

/** Um direito vigente existe? `expires_at` nulo = permanente; no passado = expirado (Pix compra
 *  dias, cartão fica sem data enquanto a assinatura estiver de pé). */
async function temDireito(db: D1Database, userId: string, key: string): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 FROM entitlements WHERE user_id = ?1 AND key = ?2 AND (expires_at IS NULL OR expires_at > datetime('now'))",
    )
    .bind(userId, key)
    .first();
  return !!row;
}

/** O mesmo teste de `hasPlan`, como expressão SQL sobre uma linha de `users` (alias dado): direito
 *  vigente ou assinatura nativa ativa. Para consultas que já leem o usuário e não podem pagar outra
 *  ida ao banco (o /me). A chave do plano continua conhecida só aqui. */
export function planSql(alias: string): string {
  return `(EXISTS (SELECT 1 FROM entitlements e WHERE e.user_id = ${alias}.id AND e.key = '${PLAN_KEY}'
             AND (e.expires_at IS NULL OR e.expires_at > datetime('now')))
    OR EXISTS (SELECT 1 FROM native_subscriptions n WHERE n.user_id = ${alias}.id AND n.status = 'active'
             AND datetime(n.expires_at) > datetime('now')))`;
}

/** A conta tem o PLANO pago vigente. */
export function hasPlan(db: D1Database, userId: string): Promise<boolean> {
  return (async () => {
    if (await temDireito(db, userId, PLAN_KEY)) return true;
    const native = await db
      .prepare(
        "SELECT 1 FROM native_subscriptions WHERE user_id=?1 AND status='active' AND datetime(expires_at) > datetime('now')",
      )
      .bind(userId)
      .first();
    return !!native;
  })();
}

/** A conta pode usar ESTA feature: pelo plano, ou por um direito explícito só dela.
 *
 *  É a única pergunta que as rotas fazem. Nenhuma delas conhece `ai:assistant`. */
export async function hasFeature(db: D1Database, userId: string, feature: PremiumFeature): Promise<boolean> {
  if (await hasPlan(db, userId)) return true;
  return temDireito(db, userId, featureKey(feature));
}

export type FeatureMap = Record<PremiumFeature, boolean>;

/** O mapa inteiro numa consulta só — o que o cliente recebe pra DESENHAR (nunca pra decidir).
 *  Autorização acontece no servidor, em cada rota; esconder botão não protege nada. */
export async function featureMap(db: D1Database, userId: string): Promise<FeatureMap> {
  const [rows, native] = await Promise.all([
    db
      .prepare(
        "SELECT key FROM entitlements WHERE user_id = ?1 AND (expires_at IS NULL OR expires_at > datetime('now'))",
      )
      .bind(userId)
      .all<{ key: string }>(),
    db
      .prepare(
        "SELECT 1 FROM native_subscriptions WHERE user_id=?1 AND status='active' AND datetime(expires_at) > datetime('now')",
      )
      .bind(userId)
      .first(),
  ]);

  const chaves = new Set((rows.results ?? []).map((r) => r.key));
  const plano = chaves.has(PLAN_KEY) || !!native;
  return Object.fromEntries(PREMIUM_FEATURES.map((f) => [f, plano || chaves.has(featureKey(f))])) as FeatureMap;
}

/** Guarda de rota: devolve a resposta de recusa quando a conta não pode, ou null quando pode.
 *
 *  402 e não 403: "existe, e é pago" é diferente de "você não tem permissão". O cliente distingue
 *  os dois pra mostrar a apresentação do recurso em vez de uma parede. */
export async function requireFeature(
  env: Env,
  userId: string,
  feature: PremiumFeature,
): Promise<{ error: string; feature: PremiumFeature } | null> {
  return (await hasFeature(env.DB, userId, feature)) ? null : { error: "premium_required", feature };
}

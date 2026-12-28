-- Assistente pago: estruturas aditivas. As funções gratuitas continuam sem depender delas.
-- `entitlements` já é o contrato comum de acesso; esta migration só registra a origem Stripe
-- e a idempotência das operações do assistente. Nenhum conteúdo de conversa é persistido.

CREATE TABLE billing_subscriptions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  stripe_customer_id TEXT NOT NULL UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  stripe_price_id TEXT,
  status TEXT NOT NULL DEFAULT 'incomplete',
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_billing_subscriptions_status ON billing_subscriptions(status);

-- Um evento Stripe só pode produzir efeitos uma vez, mesmo se houver retry da Stripe.
CREATE TABLE billing_webhook_events (
  stripe_event_id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Resultado mínimo de uma mutação para retry seguro. Não guarda prompt, resposta ou texto pessoal.
CREATE TABLE assistant_mutations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, idempotency_key, tool_name)
);

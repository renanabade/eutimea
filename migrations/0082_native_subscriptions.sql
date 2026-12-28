-- Compra nativa verificada no servidor, separada da linha histórica do plano Stripe.
-- Uma revogação em uma loja não pode apagar uma assinatura vigente de outro provedor.
CREATE TABLE native_subscriptions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active', 'expired')),
  store TEXT CHECK (store IN ('app_store', 'play_store')),
  product_id TEXT,
  expires_at TEXT,
  verified_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_native_subscriptions_check ON native_subscriptions(last_checked_at);

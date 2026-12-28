-- Recompensas por constância (ARCHITECTURE.md §13, shared/premiumReward.ts). Uma linha por
-- recompensa dada: 7 dias de Premium (Free) ou 2 congelamentos (quem já é Premium). O acesso em si
-- é uma linha de entitlements com source 'reward' e validade; esta tabela guarda o histórico e
-- serve à medição de conversão.
CREATE TABLE premium_rewards (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_on TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('premium_days', 'freezes')),
  cards_total INTEGER NOT NULL,
  until_on TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX premium_rewards_user ON premium_rewards(user_id, granted_on);

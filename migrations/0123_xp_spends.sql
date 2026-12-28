-- XP com função (ARCHITECTURE.md §13): o XP ganho vira saldo, e o saldo se troca por congelamento.
-- Uma linha por troca; o XP acumulado (o do nível) não cai, só o saldo. No máximo uma troca de cada
-- tipo por dia local, o que também barra o toque duplo.
CREATE TABLE xp_spends (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('freeze')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  local_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, kind, local_date)
);
CREATE INDEX xp_spends_user ON xp_spends(user_id);

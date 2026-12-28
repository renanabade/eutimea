-- Cartão da semana (ARCHITECTURE.md §13, shared/weeklyCard.ts). Uma linha por semana completa
-- (5 dias com 2+ missões): rende 1 congelamento a partir de completed_on e 50 XP. Só datas.
CREATE TABLE weekly_cards (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  completed_on TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, week_start)
);

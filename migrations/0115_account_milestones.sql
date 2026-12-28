-- Marcos da sequência da conta (ARCHITECTURE.md §13, shared/accountMilestones.ts). Uma linha por
-- marco ganho, para sempre: perder a sequência não o tira. announced_on = dia em que foi anunciado
-- no Hoje; NULL quando entrou calado (a melhor sequência já o tinha antes desta regra). Só datas.
CREATE TABLE account_milestones (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  days INTEGER NOT NULL CHECK(days IN (7, 14, 30, 50, 100, 200, 365, 500, 1000)),
  achieved_on TEXT NOT NULL,
  announced_on TEXT,
  PRIMARY KEY (user_id, days)
);

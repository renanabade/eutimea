-- Missões diárias (ARCHITECTURE.md §13, shared/missions.ts). As três missões do dia são gravadas na
-- primeira leitura do dia, para não mudarem quando a pessoa mexe nas ferramentas; done_at marca a
-- conclusão, que não volta atrás. O XP das missões soma destas linhas. Só tipos e números.
CREATE TABLE daily_missions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK (slot BETWEEN 0 AND 2),
  kind TEXT NOT NULL,
  target INTEGER NOT NULL,
  done_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, local_date, slot)
);

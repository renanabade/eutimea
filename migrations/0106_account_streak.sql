-- Sequência da conta (ARCHITECTURE.md §13, shared/accountStreak.ts). Uma linha por marca que deu
-- crédito, gravada por setCompletion na mesma transação da marca; a sequência se calcula destas
-- linhas, sem varrer o completion_log. Só ids, datas e números: nada de texto da pessoa.
CREATE TABLE streak_marks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL,
  local_date TEXT NOT NULL,
  planned INTEGER NOT NULL CHECK (planned IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, source_key)
);
CREATE INDEX streak_marks_user_date ON streak_marks(user_id, local_date);
CREATE INDEX streak_marks_key ON streak_marks(source_key);

-- backfilled_at marca a reconstrução a partir do histórico (feita uma vez, na primeira leitura);
-- best guarda a melhor sequência já vista, que não cai quando a janela de cálculo anda.
CREATE TABLE account_streak_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  best INTEGER NOT NULL DEFAULT 0,
  backfilled_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

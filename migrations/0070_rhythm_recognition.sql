-- Reconhecimentos acumulados do Ritmo. Aditiva e sem reescrever conclusões existentes.
ALTER TABLE users ADD COLUMN rhythm_progress_hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN rhythm_celebrations_hidden INTEGER NOT NULL DEFAULT 0;

CREATE TABLE rhythm_day_recognitions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  recognized_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id, local_date)
);
CREATE INDEX rhythm_day_recognitions_source ON rhythm_day_recognitions(user_id, source_id, local_date);

CREATE TABLE rhythm_milestones (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  days INTEGER NOT NULL CHECK(days IN (7, 30, 100)),
  achieved_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id, days)
);

CREATE TABLE rhythm_progress_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  considered_since TEXT NOT NULL,
  best_streak INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id)
);

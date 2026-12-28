-- Preferências do Assistente ficam fora do conteúdo e não guardam conversa, consulta ou resultado.
CREATE TABLE assistant_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  background_web_enabled INTEGER NOT NULL DEFAULT 1 CHECK (background_web_enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

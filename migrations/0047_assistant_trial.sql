-- Acesso experimental do Assistente: só identidade de conta e request_id, nunca conversa.
CREATE TABLE assistant_trial_uses (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, request_id)
);
CREATE INDEX idx_assistant_trial_uses_user ON assistant_trial_uses(user_id);

CREATE TABLE assistant_onboarding (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

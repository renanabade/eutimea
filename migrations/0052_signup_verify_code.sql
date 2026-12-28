-- Cadastro por senha passa a ter uma etapa pendente: o token de seis dígitos precisa de um
-- purpose próprio para nunca ser aceito pelo fluxo de link legado. SQLite não altera CHECK,
-- portanto a recriação preserva todos os links/reset ainda válidos antes da troca.
PRAGMA foreign_keys = OFF;
CREATE TABLE auth_tokens_new (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('reset', 'verify', 'verify_signup')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO auth_tokens_new SELECT id, user_id, purpose, token_hash, expires_at, used_at, created_at FROM auth_tokens;
DROP TABLE auth_tokens;
ALTER TABLE auth_tokens_new RENAME TO auth_tokens;
CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id);
PRAGMA foreign_keys = ON;

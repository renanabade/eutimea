-- migrations/0005_auth_tokens.sql — tokens de uso único p/ fluxos de auth (hoje: reset de senha).
--
-- Mesmo princípio das sessões (0001 + hardening): o D1 guarda só o SHA-256 do token; o token
-- cru vive apenas no link enviado por e-mail. Vazou o banco → nenhum link de reset é
-- reutilizável. `purpose` com CHECK deixa a tabela pronta p/ outros fluxos (verify de e-mail,
-- convite) sem migração — basta ampliar o CHECK quando existirem.
--
-- expires_at/used_at/created_at em INTEGER (epoch ms): comparação numérica direta com
-- Date.now(), sem parsing de string de data no caminho quente da confirmação.

CREATE TABLE auth_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id);

-- Login Google precisa guardar o e-mail verificado separadamente do `sub` estável do Google.
-- O e-mail NÃO identifica OAuth: provider_uid continua sendo sempre o `sub`.
ALTER TABLE auth_identities ADD COLUMN email TEXT;

UPDATE auth_identities
SET email = LOWER(provider_uid)
WHERE provider = 'password' AND email IS NULL;

CREATE INDEX idx_auth_identity_email ON auth_identities(email);

-- Estado curto de risco pré-login. Não é conteúdo de usuário: guarda somente uma chave SHA-256
-- de IP+e-mail, nunca o e-mail ou IP em claro, e expira em 15 minutos.
CREATE TABLE auth_login_risk (
  risk_key   TEXT PRIMARY KEY,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);

CREATE INDEX idx_auth_login_risk_expiry ON auth_login_risk(expires_at);

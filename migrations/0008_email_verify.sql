-- migrations/0008_email_verify.sql — confirmação de e-mail (double opt-in) + gestão de conta.
--
-- O fluxo de verificação é gated na disponibilidade do RESEND_API_KEY, igual ao reset de senha:
-- sem o segredo (dev local), o link de confirmação sai no console e a conta funciona normalmente;
-- com o segredo (produção), o e-mail é enviado de verdade. NUNCA trava o cadastro.
--
--   • users.email_verified_at — NULL = não confirmado; carimbo ISO quando o link é aberto.
--   • auth_tokens.purpose — amplia o CHECK pra aceitar 'verify' além de 'reset'. O SQLite não
--     faz ALTER de CHECK; então recria a tabela (padrão canônico) preservando as linhas vivas.

ALTER TABLE users ADD COLUMN email_verified_at TEXT;

-- Recria auth_tokens com purpose IN ('reset','verify'). Mesma forma da 0005, só o CHECK muda.
CREATE TABLE auth_tokens_new (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('reset', 'verify')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO auth_tokens_new SELECT id, user_id, purpose, token_hash, expires_at, used_at, created_at FROM auth_tokens;
DROP TABLE auth_tokens;
ALTER TABLE auth_tokens_new RENAME TO auth_tokens;
CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id);

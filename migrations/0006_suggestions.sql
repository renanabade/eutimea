-- migrations/0006_suggestions.sql — canal de sugestões do beta.
-- Um lugar simples pro usuário LOGADO mandar sugestão/feedback durante o teste.
-- `text` é CONTEÚDO do usuário — verbatim, nunca passa por i18n (CONTRACTS §8).
-- Escopo por user_id em toda leitura/escrita (CONTRACTS §9); cascade limpa junto com a conta.
--
-- Princípios travados (0001_init.sql): user_id em toda tabela; dado do usuário nunca vira chave.

PRAGMA foreign_keys = ON;

CREATE TABLE suggestions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,                    -- conteúdo do usuário — nunca i18n
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_suggestions_user ON suggestions(user_id);

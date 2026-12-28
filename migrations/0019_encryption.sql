-- 0019 · encryption — cifra em repouso, FASE 1 (notas do Caderno). Plano da mesa 2026-07-26,
-- desenho do BACKLOG §4 / ARCHITECTURE §10: master key no CLIENTE, embrulhada por senha e por
-- recovery code; chave por ESCOPO em envelope (fase 1 usa só 'notes'); o worker guarda e devolve
-- blobs sem entender nada.
--
-- ADITIVA (deploy-safety): tabelas novas vazias + colunas nullable/default em note_pages.
-- Nenhuma linha existente tocada; conta sem cifra (enc_state ausente = 'off') não muda em nada.
-- O texto CLARO só sai do banco no commit da migração client-side, DEPOIS de export + round-trip
-- verificado (regra da casa: se algo pode morrer, exporta e avisa antes).

PRAGMA foreign_keys = ON;

CREATE TABLE user_keys (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mk_wrapped_pw TEXT NOT NULL,             -- envelope JSON v1 (KEK da senha, PBKDF2 600k no browser)
  mk_wrapped_rc TEXT NOT NULL,             -- envelope JSON v1 (KEK do recovery code, HKDF)
  enc_state     TEXT NOT NULL DEFAULT 'off' CHECK (enc_state IN ('off','migrating','on')),
  key_version   INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE content_keys (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope       TEXT NOT NULL,               -- fase 1: 'notes'; futuro: 'source:<id>'
  wrapped_key TEXT NOT NULL,               -- embrulhada pela MK (trocar senha nunca re-cifra conteúdo)
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, scope)
);
CREATE INDEX idx_content_keys_user ON content_keys(user_id);

-- colunas PARALELAS: durante a migração client-side o claro e o cifrado coexistem na linha;
-- enc=1 só depois do commit (que esvazia o claro). Leitor decide pelo flag, nunca por adivinhação.
ALTER TABLE note_pages ADD COLUMN title_enc TEXT;
ALTER TABLE note_pages ADD COLUMN body_enc TEXT;
ALTER TABLE note_pages ADD COLUMN enc INTEGER NOT NULL DEFAULT 0;

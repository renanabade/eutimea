-- 0027_copy_invites.sql — envio de uma cópia independente por link.
--
-- Diferente de share_invites: aceitar não cria colaboração. A pessoa recebe uma nova
-- fonte, com novos IDs e nova cifra, e o vínculo com a fonte original termina ali.
-- Cada link é de uso único. A tabela de aceites também funciona como trava atômica:
-- o UNIQUE do token faz uma segunda tentativa concorrente abortar o mesmo DB.batch.

CREATE TABLE copy_invites (
  token      TEXT PRIMARY KEY,
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_id, created_by)
);
CREATE INDEX idx_copy_invites_created_by ON copy_invites(created_by, expires_at);

CREATE TABLE copy_invite_acceptances (
  token              TEXT PRIMARY KEY REFERENCES copy_invites(token) ON DELETE CASCADE,
  accepted_by        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted_source_id TEXT NOT NULL,
  accepted_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_copy_invite_acceptances_user ON copy_invite_acceptances(accepted_by);

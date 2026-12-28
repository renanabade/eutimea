-- 0007_sharing.sql — fonte COMPARTILHADA entre contas (fase 1, decisão do autor 2026-07-06).
--
-- A unidade de compartilhamento é a FONTE: o dono segue em sources.user_id; convidados
-- entram em source_members (papel 'editor': CRUD de itens + marcar/desmarcar). O convite
-- é por LINK (share_invites.token), multi-uso até expirar/ser revogado — 1 link vivo por
-- fonte. "Quem marcou" já existe de graça: completion_log.user_id é o autor da marca.
-- Cascades no padrão do schema (0001): apagar fonte/usuário limpa membership e convites.

CREATE TABLE source_members (
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'editor',      -- fase 1: só 'editor' (CRUD de item + marca)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (source_id, user_id)
);
CREATE INDEX idx_source_members_user ON source_members(user_id);

CREATE TABLE share_invites (
  token      TEXT PRIMARY KEY,                    -- viaja na URL /convite/:token
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_share_invites_source ON share_invites(source_id);

-- Quem criou o item (autoria dentro da fonte compartilhada). NULL = o dono (itens
-- pré-compartilhamento e criações do próprio dono). Item criado por um MEMBRO grava
-- created_by = o membro, mas source_items.user_id continua o DONO (a fonte é a casa;
-- limites e queries por dono seguem consistentes). Se o membro-autor for apagado, a
-- autoria vira NULL sem derrubar o item do dono (ON DELETE SET NULL).
ALTER TABLE source_items ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;

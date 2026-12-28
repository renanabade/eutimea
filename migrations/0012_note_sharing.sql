-- 0012_note_sharing.sql — compartilhar PÁGINA/PASTA do Caderno (note_pages) entre contas (#6).
--
-- Espelha 0007 (fontes), mas a UNIDADE é o NÓ da árvore: compartilhar uma PASTA compartilha a
-- subárvore inteira (o acesso SOBE pelos ancestrais — ver worker/lib/access.ts:noteAccess). O
-- convidado entra em note_page_members (papel 'editor': edita título/corpo das páginas do galho;
-- estrutura — mover/apagar/criar — segue só do dono). Convite por LINK (note_invites.token),
-- reusa a MESMA tela /convite/:token das fontes (o backend resolve as duas tabelas). Cascades no
-- padrão do schema: apagar o nó/usuário limpa membership e convites. Aditivo puro — nenhum dado
-- existente muda; sessão não cai (0012 roda no deploy sem tocar linha de note_pages).

CREATE TABLE note_page_members (
  note_page_id TEXT NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'editor',         -- fase 1: só 'editor' (edita conteúdo do galho)
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (note_page_id, user_id)
);
CREATE INDEX idx_note_page_members_user ON note_page_members(user_id);

CREATE TABLE note_invites (
  token        TEXT PRIMARY KEY,                        -- viaja na URL /convite/:token (mesma tela das fontes)
  note_page_id TEXT NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
  created_by   TEXT NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  expires_at   TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_note_invites_page ON note_invites(note_page_id);

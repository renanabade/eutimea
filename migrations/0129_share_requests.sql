-- Convite de compartilhamento para um amigo (CONTRACTS.md §13). O dono de uma fonte escolhe um amigo
-- (friendships) e nasce um pedido. O pedido não dá acesso a nada: quem recebe vê só o nome da fonte e
-- de quem convidou, e vira participante (source_members) se aceitar. Recusar ou cancelar apaga a linha.
-- O link de convite (share_invites) continua como era.
--
-- Aditiva: o Worker anterior ignora a tabela.
CREATE TABLE share_requests (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  from_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_id, to_user)
);
CREATE INDEX share_requests_to ON share_requests(to_user);
CREATE INDEX share_requests_from ON share_requests(from_user);

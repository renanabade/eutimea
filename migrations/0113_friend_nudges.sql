-- Cutucão entre amigos (ARCHITECTURE.md §13): um por dia, de uma conta para a outra, só enquanto o
-- amigo ainda não contou o dia. Aparece para quem recebe ao abrir o app (não há push do servidor).
CREATE TABLE friend_nudges (
  from_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (from_user, to_user, local_date)
);
CREATE INDEX friend_nudges_to ON friend_nudges(to_user, local_date);

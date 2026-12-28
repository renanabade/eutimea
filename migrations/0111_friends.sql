-- Amigos (ARCHITECTURE.md §13). Só por convite: cada conta tem um link próprio (guardado como hash,
-- trocável), e quem abre e aceita vira amigo de quem convidou. O amigo vê só o número da sequência,
-- o nível e se a pessoa já contou o dia; nunca nome de item ou texto. Qualquer um desfaz.

CREATE TABLE friend_invites (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Uma linha por par, com user_a < user_b, para o par não existir duas vezes.
CREATE TABLE friendships (
  id TEXT PRIMARY KEY,
  user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (user_a < user_b),
  UNIQUE (user_a, user_b)
);
CREATE INDEX friendships_b ON friendships(user_b);

-- 1 = não mostrar nada aos amigos (nem sequência, nem nível, nem o dia).
ALTER TABLE users ADD COLUMN friends_hidden INTEGER NOT NULL DEFAULT 0;

-- Retrato para os amigos, gravado a cada leitura da própria sequência: o número e o último dia
-- local que contou. Os amigos leem isto em vez de recalcular a sequência de outra conta.
ALTER TABLE account_streak_state ADD COLUMN current_streak INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_streak_state ADD COLUMN last_credit_on TEXT;

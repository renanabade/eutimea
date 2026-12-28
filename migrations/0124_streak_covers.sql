-- Dias que a sequência atravessa sem cobrar marca (ARCHITECTURE.md §13): a pausa planejada do
-- Premium (viagem, doença) e o resgate feito pelo suporte. O dia coberto deixa de ser programado
-- para a sequência; as marcas e os congelamentos gravados não mudam. `note` guarda o motivo do
-- resgate, sem texto da pessoa.
CREATE TABLE streak_covers (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pause', 'support')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, local_date)
);

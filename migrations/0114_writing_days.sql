-- Dias de escrita no Caderno (ARCHITECTURE.md §13, shared/xp.ts). Uma linha por conta e dia local
-- em que a pessoa escreveu no corpo de uma página; quem conta é quem escreveu, não o dono do
-- caderno. Só a data: nada do texto. Dá XP e não sustenta a sequência; não há reconstrução do
-- passado, porque note_pages guarda só a última edição.
CREATE TABLE writing_days (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, local_date)
);

-- 0029_item_assignees.sql — responsável opcional por item em uma fonte compartilhada.
--
-- Fica fora do payload cifrado porque é uma relação entre contas. Ausência de linha é o
-- padrão; remover alguém da fonte também remove suas atribuições sem tocar no conteúdo.

CREATE TABLE source_item_assignees (
  item_id     TEXT PRIMARY KEY REFERENCES source_items(id) ON DELETE CASCADE,
  source_id   TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_id, item_id)
);
CREATE INDEX idx_source_item_assignees_source ON source_item_assignees(source_id, user_id);

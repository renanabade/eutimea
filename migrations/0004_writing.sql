-- migrations/0004_writing.sql — "Escrever": workspace de escrita tipo Notion-light.
-- Árvore pasta→página numa ÚNICA tabela self-referential (kind 'folder'|'page'); a página
-- guarda o texto em `body` (autosave, reusa a superfície do note na UI). Separada de
-- categories/sources de propósito: o diário NÃO polui as Áreas (docs/HANDOFF_FASES_4_5.md Fase 5).
--
-- Princípios travados (0001_init.sql): user_id em toda tabela; dado do usuário nunca passa por i18n.

PRAGMA foreign_keys = ON;

CREATE TABLE note_pages (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  TEXT REFERENCES note_pages(id) ON DELETE CASCADE,  -- NULL = raiz do workspace
  kind       TEXT NOT NULL DEFAULT 'page',   -- 'folder' (agrupa) | 'page' (tem body)
  title      TEXT NOT NULL DEFAULT '',       -- conteúdo do usuário — nunca i18n
  body       TEXT NOT NULL DEFAULT '',       -- texto da página (markdown leve); vazio em folder
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_note_pages_user   ON note_pages(user_id);
CREATE INDEX idx_note_pages_parent ON note_pages(parent_id);

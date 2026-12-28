-- Um responsavel opcional por evento/serie compartilhada. A ausencia continua sendo o padrao.
CREATE TABLE agenda_event_assignees (
  event_id TEXT PRIMARY KEY REFERENCES agenda_events(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_agenda_event_assignees_source ON agenda_event_assignees(source_id);
CREATE INDEX idx_agenda_event_assignees_user ON agenda_event_assignees(user_id);


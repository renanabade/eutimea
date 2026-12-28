-- Links de assinatura dos calendários do eutimea para outros apps (#75). Só o hash do token fica
-- no banco; o link inteiro aparece uma vez, quando é gerado. `scope='all'` junta os calendários
-- escolhidos em calendar_feed_sources; `scope='source'` é um calendário só.
CREATE TABLE calendar_feeds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('all', 'source')),
  source_id TEXT REFERENCES sources(id) ON DELETE CASCADE,
  hide_details INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_accessed_on TEXT,
  revoked_at TEXT
);
CREATE INDEX calendar_feeds_user ON calendar_feeds(user_id);
CREATE TABLE calendar_feed_sources (
  feed_id TEXT NOT NULL REFERENCES calendar_feeds(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  PRIMARY KEY (feed_id, source_id)
);

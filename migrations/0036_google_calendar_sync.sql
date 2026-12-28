-- Conexão OAuth por conta. O refresh token é AES-GCM com GOOGLE_TOKEN_KEK; nunca texto claro.
CREATE TABLE google_calendar_connections (
  user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  source_id         TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  google_email      TEXT NOT NULL,
  calendar_id       TEXT NOT NULL DEFAULT 'primary',
  refresh_token_enc TEXT NOT NULL,
  sync_token        TEXT,
  last_synced_at    TEXT,
  last_error        TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_id)
);

-- State OAuth opaco, curto e single-use.
CREATE TABLE google_calendar_oauth_states (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_google_calendar_oauth_expiry ON google_calendar_oauth_states(expires_at);

-- O vínculo é o que faz os eventos serem irmãos: ambos seguem editáveis e nenhum lado é
-- reconstruído como um espelho descartável. agenda_event_id fica nullable para tombstones.
CREATE TABLE google_calendar_event_links (
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id        TEXT NOT NULL,
  agenda_event_id  TEXT,
  google_event_id  TEXT NOT NULL,
  google_etag      TEXT,
  local_synced_at  TEXT,
  google_updated_at TEXT,
  local_deleted_at TEXT,
  PRIMARY KEY (user_id, google_event_id)
);
CREATE UNIQUE INDEX idx_google_calendar_local_event
  ON google_calendar_event_links(user_id, agenda_event_id)
  WHERE agenda_event_id IS NOT NULL;
CREATE INDEX idx_google_calendar_links_source
  ON google_calendar_event_links(user_id, source_id);

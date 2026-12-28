-- Calendário assinado por link iCal (#75): a fonte é um `sources.type='calendar'` comum, somente
-- leitura enquanto tiver uma linha aqui. O link é segredo e fica cifrado com CALENDAR_LINK_KEK;
-- `url_label` é só host + final, para a interface.
CREATE TABLE calendar_subscriptions (
  source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url_enc TEXT NOT NULL,
  url_label TEXT NOT NULL,
  etag TEXT,
  last_modified TEXT,
  content_hash TEXT,
  refresh_minutes INTEGER NOT NULL DEFAULT 60,
  last_fetched_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  unsupported_count INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX calendar_subscriptions_due ON calendar_subscriptions(next_attempt_at);
CREATE INDEX calendar_subscriptions_user ON calendar_subscriptions(user_id);

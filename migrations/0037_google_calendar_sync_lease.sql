-- Impede duas sincronizações da mesma conta de criarem/alterarem o mesmo evento ao mesmo tempo.
-- `last_attempted_at` também faz o cron girar entre contas mesmo quando uma conexão está falhando.
ALTER TABLE google_calendar_connections ADD COLUMN last_attempted_at TEXT;
ALTER TABLE google_calendar_connections ADD COLUMN sync_lock_token TEXT;
ALTER TABLE google_calendar_connections ADD COLUMN sync_lock_until TEXT;
ALTER TABLE google_calendar_connections ADD COLUMN sync_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE google_calendar_connections ADD COLUMN connection_generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE google_calendar_connections ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE google_calendar_connections ADD COLUMN next_attempt_at TEXT;

CREATE INDEX idx_google_calendar_sync_queue
  ON google_calendar_connections(COALESCE(last_attempted_at, last_synced_at, created_at));

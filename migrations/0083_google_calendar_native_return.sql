-- Retorno OAuth nativo sem cookie compartilhado entre Browser e WebView.
-- O desafio pertence ao dispositivo; o callback só carrega um recibo descartável.
ALTER TABLE google_calendar_oauth_states ADD COLUMN native_challenge TEXT;

CREATE TABLE google_calendar_native_receipts (
  receipt_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('connected','connection_failed')),
  return_to TEXT CHECK(return_to IS NULL OR return_to='onboarding'),
  expires_at INTEGER NOT NULL
);
CREATE INDEX google_calendar_native_receipts_user ON google_calendar_native_receipts(user_id);
CREATE INDEX google_calendar_native_receipts_expiry ON google_calendar_native_receipts(expires_at);

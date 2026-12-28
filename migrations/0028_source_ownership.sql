-- 0028_source_ownership.sql — transferência explícita de propriedade de uma fonte.
--
-- O pedido só pode apontar para alguém que já participa da fonte. O aceite é deliberado;
-- depois dele, o dono anterior continua como participante, o que mantém um caminho seguro
-- para conversar e, se necessário, transferir de volta.

CREATE TABLE source_transfer_requests (
  source_id    TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at   TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (from_user_id != to_user_id)
);
CREATE INDEX idx_source_transfer_requests_target ON source_transfer_requests(to_user_id, expires_at);

CREATE TABLE source_ownership_history (
  id           TEXT PRIMARY KEY,
  source_id    TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_source_ownership_history_source ON source_ownership_history(source_id, accepted_at);

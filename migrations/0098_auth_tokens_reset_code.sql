-- Password reset by code (#82): the app asks for a six-digit code instead of the e-mail link.
-- The code needs its own purpose: the link routes look tokens up by hash alone, where a six-digit
-- code would be guessable across accounts.
-- SQLite cannot alter a CHECK: same recreation as 0052, keeping every pending row.
PRAGMA foreign_keys = OFF;
CREATE TABLE auth_tokens_new (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('reset', 'verify', 'verify_signup', 'login_unlock', 'reset_code')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO auth_tokens_new SELECT id, user_id, purpose, token_hash, expires_at, used_at, created_at FROM auth_tokens;
DROP TABLE auth_tokens;
ALTER TABLE auth_tokens_new RENAME TO auth_tokens;
CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id);
PRAGMA foreign_keys = ON;

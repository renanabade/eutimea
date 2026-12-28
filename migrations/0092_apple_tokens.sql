-- Sign in with Apple: o refresh token que a Apple entrega no login, cifrado (secretEnvelope), só
-- para revogar o acesso quando a conta é apagada (App Review 5.1.1(v)). Um por identidade Apple e
-- por client (app iOS ou Services ID da web). A identidade em si vive em auth_identities.
CREATE TABLE apple_tokens (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id  TEXT NOT NULL,
  sub        TEXT NOT NULL,
  envelope   TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, client_id)
);

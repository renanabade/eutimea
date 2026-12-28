-- Serializes checkout/account deletion across Worker isolates and preserves Stripe retry keys.
CREATE TABLE billing_lifecycle (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lock_token TEXT,
  lock_until INTEGER NOT NULL DEFAULT 0,
  deleting INTEGER NOT NULL DEFAULT 0,
  checkout_key TEXT,
  checkout_body TEXT,
  checkout_id TEXT
);

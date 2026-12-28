-- "Não notificar" por item (#73). Só a identidade do item, sem título nem conteúdo:
-- task:<id>, bill:<finance_subscriptions.id> (a série inteira), statement:<id do cartão>, study:<id>.
CREATE TABLE notification_mutes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, item_key)
);

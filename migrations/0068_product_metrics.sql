ALTER TABLE users ADD COLUMN product_metrics_enabled INTEGER NOT NULL DEFAULT 1 CHECK(product_metrics_enabled IN (0, 1));

CREATE TABLE product_metric_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK(event IN ('first_value','rediscovery','meaningful_return','resume','receipt','reminder_delivery')),
  dedupe_hash TEXT NOT NULL CHECK(length(dedupe_hash) = 64),
  occurred_on TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  PRIMARY KEY(user_id, event, dedupe_hash)
);

CREATE INDEX idx_product_metric_aggregate ON product_metric_events(occurred_on, event);

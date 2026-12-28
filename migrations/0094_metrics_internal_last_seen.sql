-- 0094 — métricas de retenção e funil (#74). Aditiva para quem já usa o app.
-- last_seen_on: só a data do último acesso autenticado (nunca hora). is_internal: contas da equipe,
-- por domínio (INTERNAL_EMAIL_DOMAINS) ou por flag do mod; demo conta como interna nas consultas.
ALTER TABLE users ADD COLUMN last_seen_on TEXT;
ALTER TABLE users ADD COLUMN is_internal INTEGER NOT NULL DEFAULT 0 CHECK(is_internal IN (0, 1));

-- O CHECK do SQLite não se altera: a tabela é reconstruída com os eventos novos e os mesmos dados.
CREATE TABLE product_metric_events_next (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK(event IN ('first_value','rediscovery','meaningful_return','resume','receipt','reminder_delivery',
    'app_open','first_item_created','paywall_view','checkout_start','reminder_opt_in')),
  dedupe_hash TEXT NOT NULL CHECK(length(dedupe_hash) = 64),
  occurred_on TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  PRIMARY KEY(user_id, event, dedupe_hash)
);
INSERT INTO product_metric_events_next(user_id, event, dedupe_hash, occurred_on, created_at)
  SELECT user_id, event, dedupe_hash, occurred_on, created_at FROM product_metric_events;
DROP TABLE product_metric_events;
ALTER TABLE product_metric_events_next RENAME TO product_metric_events;
CREATE INDEX idx_product_metric_aggregate ON product_metric_events(occurred_on, event);

-- Primeiro item da conta: uma vez por conta (hash fixo = sha256("first_item_created\0ever")).
-- Contas que já têm itens recebem o marco no dia do primeiro item, para o gatilho não marcar o
-- próximo item delas como se fosse o primeiro.
INSERT OR IGNORE INTO product_metric_events(user_id, event, dedupe_hash, occurred_on)
  SELECT u.id, 'first_item_created', '6221bd8c12ba3a0d72424991ad1b343bad81545de7cfa761beaa36c0dbb51be6', substr(MIN(f.created_at), 1, 10)
  FROM users u JOIN (
    SELECT user_id, created_at FROM source_items
    UNION ALL SELECT user_id, created_at FROM note_pages
  ) f ON f.user_id = u.id
  WHERE u.product_metrics_enabled = 1
  GROUP BY u.id;

CREATE TRIGGER product_metric_first_item_source AFTER INSERT ON source_items BEGIN
  INSERT OR IGNORE INTO product_metric_events(user_id, event, dedupe_hash, occurred_on)
    SELECT id, 'first_item_created', '6221bd8c12ba3a0d72424991ad1b343bad81545de7cfa761beaa36c0dbb51be6', date('now')
    FROM users WHERE id = NEW.user_id AND product_metrics_enabled = 1;
END;
CREATE TRIGGER product_metric_first_item_page AFTER INSERT ON note_pages BEGIN
  INSERT OR IGNORE INTO product_metric_events(user_id, event, dedupe_hash, occurred_on)
    SELECT id, 'first_item_created', '6221bd8c12ba3a0d72424991ad1b343bad81545de7cfa761beaa36c0dbb51be6', date('now')
    FROM users WHERE id = NEW.user_id AND product_metrics_enabled = 1;
END;

-- Backfill de is_internal só por domínio (eutimea.com, interno.test e subdomínios). O Worker
-- aplica a mesma regra lendo INTERNAL_EMAIL_DOMAINS; contas de QA e pessoais usam a flag do mod.
UPDATE users SET is_internal = 1 WHERE id IN (
  SELECT user_id FROM auth_identities WHERE email IS NOT NULL AND (
    lower(email) LIKE '%@eutimea.com' OR lower(email) LIKE '%.eutimea.com'
    OR lower(email) LIKE '%@interno.test' OR lower(email) LIKE '%.interno.test'));

-- Web push do lembrete diário (#73). O envio é sem conteúdo: nada da rotina passa pelo serviço de
-- push do navegador. Guardamos só o endereço da inscrição e o horário/dias escolhidos, para o cron
-- não precisar abrir hábitos cifrados.
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_push_subscriptions_user ON push_subscriptions(user_id);

CREATE TABLE push_daily_reminders (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  remind_at TEXT NOT NULL,
  dow_json TEXT NOT NULL,
  last_sent_day TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

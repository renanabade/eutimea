-- Cota mensal do Assistente no Free (#68): conta conversas, não mensagens. Uma linha por conversa
-- usada no mês (UTC, `YYYY-MM`). Sem chave estrangeira para a conversa: apagar a conversa não
-- devolve a cota do mês.
CREATE TABLE assistant_free_conversations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, period, conversation_id)
);

-- Prioridades do dia no Hoje (CONTRACTS.md §18). Até três por conta e dia local: só as source_key
-- dos itens, nunca o texto. São pessoais (um item de quadro compartilhado vira prioridade de quem
-- escolheu, não do outro) e não concluem nada. client_updated_at (ms do aparelho) decide entre
-- aparelhos: a escolha mais nova vence, também quando chega depois de um período offline.
CREATE TABLE today_priorities (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  keys_json TEXT NOT NULL,
  client_updated_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, local_date)
);

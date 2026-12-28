-- 0013 · user_source_prefs — preferências POR PESSOA sobre uma fonte (própria OU compartilhada).
--
-- Teste geral 2026-07 (pedido do autor): "você pode escolher tudo que aparece no Hoje" — um
-- toggle por fonte, que vale PRA CONTA (não pro dono da fonte): numa fonte compartilhada, o
-- membro esconder do Hoje dele não mexe no Hoje do dono. Por isso NÃO vive em sources.config
-- (do dono) nem em item_flags (estado COMUM da fonte).
--
-- ADITIVA (deploy-safety): tabela nova, zero linhas tocadas; ausência de linha = padrão
-- (aparece no Hoje). Cascade limpa junto com a conta/fonte.

CREATE TABLE user_source_prefs (
  user_id    TEXT NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  hide_today INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id)
);

CREATE INDEX idx_user_source_prefs_user ON user_source_prefs(user_id);

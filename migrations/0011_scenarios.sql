-- eutimea — ROTINAS TROCÁVEIS (perfis de rotina). ADITIVO, no-op no deploy.
-- Modelo "Cenário Leve" (painel de design 2026-07-14, aprovado pelo autor): pertencimento ÚNICO —
-- cada fonte tem um scenario_id (a Rotina a que pertence); trocar de rotina é uma LENTE (a UI filtra,
-- nada se move no banco; a Rotina 1 fica intacta). O motor (getItemsForDate) NÃO muda — o filtro
-- reusa o padrão do `hidden`.
--
-- NULL/NULL = "Rotina 1" implícita: source.scenario_id NULL + users.active_scenario_id NULL faz o
-- filtro ser NO-OP → todo usuário atual vê EXATAMENTE o conjunto de hoje. Zero backfill. A Rotina 1
-- só vira uma linha real de `scenarios` quando a pessoa cria a 2ª. Sessão e dado intactos.
--
-- Princípios (0001_init.sql): user_id em toda tabela; `name` é dado do usuário, nunca i18n (§8).

PRAGMA foreign_keys = ON;

CREATE TABLE scenarios (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,                    -- conteúdo do usuário ("Viagem", "Casa") — nunca i18n
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_scenarios_user ON scenarios(user_id);

-- A que Rotina a fonte pertence. NULL = "Rotina 1" implícita (a base, sem linha em scenarios).
-- SQLite não faz FK em ALTER — a integridade (o scenario é do mesmo user) é validada no worker.
ALTER TABLE sources ADD COLUMN scenario_id TEXT;
CREATE INDEX idx_sources_scenario ON sources(scenario_id);

-- Rotina ATIVA do usuário. NULL = está na "Rotina 1" implícita (vê tudo que é NULL + o global).
ALTER TABLE users ADD COLUMN active_scenario_id TEXT;

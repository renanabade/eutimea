-- eutimea — schema inicial canônico (Cloudflare D1 / SQLite)
-- Migration-first: este arquivo é a fonte da verdade do schema. Alterações futuras
-- entram como novas migrations (0002_*, 0003_*), nunca editando esta retroativamente.
--
-- Princípios travados (ver docs/CONTRACTS.md):
--   1. MULTIUSUÁRIO desde o dia 1: user_id em TODA tabela de dados; todo query é escopado por user_id.
--   2. NOMES FUNCIONAIS E NEUTROS: sem tema Dark Souls no banco (Bonfire/Kindling/etc são só rótulos de UI).
--   3. DADO DO USUÁRIO NUNCA PASSA POR i18n: name/title/payload são verbatim; tradução é só na UI.
--   4. completion_log é o coração: marcar = uma linha por chave canônica. Reset semanal é derivado da chave.

PRAGMA foreign_keys = ON;

-- ============================================================================
-- IDENTIDADE / CONTA
-- ============================================================================

-- Usuário. is_demo=1 marca a conta "mascote": rotina exemplar, só-leitura, clonável
-- por outros usuários no onboarding (a solução para "app vazio e intimidante").
CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  display_name TEXT,
  locale      TEXT NOT NULL DEFAULT 'pt',        -- 'pt' | 'en' | 'es'  (só UI)
  theme       TEXT NOT NULL DEFAULT 'base-dark', -- id do tema ativo
  color_mode  TEXT NOT NULL DEFAULT 'auto',      -- 'light' | 'dark' | 'auto'
  plan        TEXT NOT NULL DEFAULT 'free',      -- 'free' | 'contributor' | 'paid'
  is_demo     INTEGER NOT NULL DEFAULT 0,        -- 1 = conta mascote (read-only, clonável)
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Login. Multiusuário pronto, mas o MVP pode usar só provider='password'.
-- OAuth (google) e passkey (webauthn) entram depois SEM migração de dados.
CREATE TABLE auth_identities (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL,                    -- 'password' | 'google' | 'passkey'
  provider_uid TEXT NOT NULL,                    -- email / sub OAuth / credential id
  secret       TEXT,                             -- hash de senha / chave pública
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (provider, provider_uid)
);
CREATE INDEX idx_auth_user ON auth_identities(user_id);

-- Sessão por cookie HttpOnly no D1 (remember de 180 dias herdado do firelink).
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,                   -- token opaco
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- ============================================================================
-- ESTRUTURA MODULAR: categorias (life-areas) → pastas → fontes
-- ============================================================================

-- Categoria (life-area). "Pasta" NÃO é um tipo separado: é só uma categoria com
-- parent_id preenchido. Assim "Biblioteca" pode ser categoria de topo (parent_id NULL)
-- para uma pessoa OU pasta dentro de "Mind" (parent_id = id de Mind) para outra —
-- mesmo objeto. UX expõe 1 nível por padrão; o dado não tranca profundidade maior.
CREATE TABLE categories (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  TEXT REFERENCES categories(id) ON DELETE CASCADE,  -- NULL = topo; preenchido = "pasta"
  name       TEXT NOT NULL,                      -- conteúdo do usuário (nunca i18n)
  icon       TEXT,
  color      TEXT,
  position   INTEGER NOT NULL DEFAULT 0,
  hidden     INTEGER NOT NULL DEFAULT 0,         -- ocultável: some do menu/Today sem apagar
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_categories_user   ON categories(user_id);
CREATE INDEX idx_categories_parent ON categories(parent_id);

-- Fonte (a "página"/feature: lista, ritmo, calendário...). type define o motor.
-- config_json guarda a config do motor, incluindo occurrence_granularity (ver CONTRACTS.md).
--   type ∈ 'list' | 'rhythm' | 'conveyor' | 'planner' | 'reading_list'
--        | 'calendar' | 'picker' | 'note'
CREATE TABLE sources (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  title       TEXT NOT NULL,                     -- conteúdo do usuário (nunca i18n)
  icon        TEXT,
  color       TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',        -- ex: {"occurrence_granularity":"week","slots_per_day":3}
  position    INTEGER NOT NULL DEFAULT 0,
  hidden      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sources_user ON sources(user_id);

-- Junção many-to-many: UMA fonte pertence a VÁRIAS categorias.
-- É o "lista de livros aparece em Estudos E Trabalho E Lazer" sem duplicar dado.
-- Filtro por categoria = pertencimento por tag (não árvore de pai único).
CREATE TABLE source_categories (
  source_id   TEXT NOT NULL REFERENCES sources(id)    ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source_id, category_id)
);
CREATE INDEX idx_source_categories_cat ON source_categories(category_id);

-- Itens de uma fonte (sub-listas, livros, disciplinas, slots de ritmo, atividades do NOW...).
-- Fontes geradas por regra (conveyor) podem manter itens no config_json; fontes itemizadas
-- (list, reading_list, planner, picker) persistem linhas aqui.
CREATE TABLE source_items (
  id           TEXT PRIMARY KEY,
  source_id    TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id)   ON DELETE CASCADE,  -- denormalizado p/ escopo rápido
  kind         TEXT,                              -- 'sublist' | 'book' | 'discipline' | 'slot' | 'activity' ...
  title        TEXT NOT NULL,                     -- conteúdo do usuário (nunca i18n)
  payload_json TEXT NOT NULL DEFAULT '{}',
  position     INTEGER NOT NULL DEFAULT 0,
  hidden       INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_source_items_source ON source_items(source_id);
CREATE INDEX idx_source_items_user   ON source_items(user_id);

-- ============================================================================
-- ESTADO DE EXECUÇÃO: o contrato central do firelink
-- ============================================================================

-- completion_log: UMA linha por marcação. source_key = `${sourceId}|${occurrenceKey}|${itemKey}`.
-- occurrenceKey depende da granularidade da fonte (config.occurrence_granularity):
--   'date'     → 'YYYY-MM-DD'                    (ex: tarefa de um dia)
--   'week'     → 'week-<segunda>-dow-N'          (ritmo: reset automático toda segunda)
--   'identity' → 'fixo' | 'mod-NN' | itemId      (ex: livro = permanente por item)
-- RESET SEMANAL É DERIVADO DA CHAVE: nova segunda → nova chave → não há linha → renderiza desmarcado.
-- Nunca apagar histórico para "resetar".
CREATE TABLE completion_log (
  source_key   TEXT PRIMARY KEY,                  -- chave canônica composta
  user_id      TEXT NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  source_id    TEXT REFERENCES sources(id) ON DELETE CASCADE,
  scope_key    TEXT,                              -- a parte occurrenceKey (p/ consultas por período / limpeza)
  done         INTEGER NOT NULL DEFAULT 1,
  completed_at TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_completion_user   ON completion_log(user_id);
CREATE INDEX idx_completion_source ON completion_log(source_id);

-- item_flags: a SEGUNDA flag, ortogonal ao completion_log. Generaliza o lore_state.
-- Ex: 'highlight' (relendo um livro) — independente de 'lido' e combinada só na renderização,
-- o que preserva a máquina de 3 estados do Lore (azul → riscado → branco/releitura).
CREATE TABLE item_flags (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL,                       -- mesmo espaço de chave do completion_log
  flag       TEXT NOT NULL,                       -- 'highlight' | 'spontaneous' | ...
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_key, flag)
);
CREATE INDEX idx_item_flags_user ON item_flags(user_id);

-- ============================================================================
-- CALENDÁRIO: a ÚNICA fonte que escreve as próprias linhas (exceção ao "espelho")
-- ============================================================================

-- Eventos da agenda. Recorrência é materializada em memória a partir de recurrence_json,
-- nunca pré-gravada como N linhas.
CREATE TABLE agenda_events (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id       TEXT REFERENCES sources(id) ON DELETE CASCADE,  -- a fonte type='calendar'
  series_id       TEXT,                           -- agrupa uma série de recorrência
  title           TEXT NOT NULL,                  -- conteúdo do usuário
  date            TEXT NOT NULL,                  -- 'YYYY-MM-DD' (início da série / data única)
  start_time      TEXT,                           -- 'HH:MM' ou NULL
  end_time        TEXT,
  all_day         INTEGER NOT NULL DEFAULT 0,
  tone            TEXT,                            -- token da escala de 5 níveis de urgência
  recurrence_json TEXT,                            -- {freq,interval,byDays,until,count} ou NULL
  payload_json    TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_agenda_events_user   ON agenda_events(user_id);
CREATE INDEX idx_agenda_events_series ON agenda_events(series_id);

-- Exceções por ocorrência: cancelar/modificar UM dia vs a série inteira.
CREATE TABLE agenda_exceptions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  series_id     TEXT NOT NULL,
  original_date TEXT NOT NULL,                     -- a ocorrência sobrescrita
  action        TEXT NOT NULL,                     -- 'cancel' | 'modify'
  payload_json  TEXT NOT NULL DEFAULT '{}',
  UNIQUE (series_id, original_date)
);

-- ============================================================================
-- DIREITOS / SYNC
-- ============================================================================

-- Direitos desbloqueados (temas opcionais, plano pago, IA). Checado SEMPRE no servidor.
CREATE TABLE entitlements (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,                        -- 'theme:aurora' | 'plan:paid' | 'ai:assistant'
  source     TEXT,                                 -- 'billing' | 'appstore' | 'playstore' | 'manual'
  expires_at TEXT,                                 -- NULL = permanente
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, key)
);
CREATE INDEX idx_entitlements_user ON entitlements(user_id);

-- Metadados de última escrita (opcional; base para sync offline futuro).
CREATE TABLE sync_meta (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, key)
);

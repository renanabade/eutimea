-- eutimea — seed da CONTA-MASCOTE (ARCHITECTURE §4: onboarding sem app vazio).
-- Conta is_demo=1, só-leitura e browsable; o onboarding clona daqui para a conta do usuário.
-- Tudo aqui é DADO DO USUÁRIO (verbatim, locale-agnóstico) — nunca passa por i18n (CONTRACTS §8).
-- IDs fixos com prefixo 'demo-' para a lógica de clone referenciar com estabilidade.

-- Usuário mascote --------------------------------------------------------------------
INSERT INTO users (id, display_name, locale, is_demo)
VALUES ('demo-user', 'Rotina exemplo', 'pt', 1);

-- Categorias / life-areas (parent_id NULL = topo; 'demo-cat-leituras' é pasta de Mente) ---
INSERT INTO categories (id, user_id, parent_id, name, icon, color, position) VALUES
  ('demo-cat-corpo',    'demo-user', NULL,             'Corpo',    '🫀', NULL, 0),
  ('demo-cat-mente',    'demo-user', NULL,             'Mente',    '🧠', NULL, 1),
  ('demo-cat-casa',     'demo-user', NULL,             'Casa',     '🏠', NULL, 2),
  ('demo-cat-leituras', 'demo-user', 'demo-cat-mente', 'Leituras', '📚', NULL, 0);

-- Fontes — uma por motor, p/ a conta demo mostrar o leque (ARCHITECTURE §5) --------------
INSERT INTO sources (id, user_id, type, title, icon, config_json, position) VALUES
  ('demo-src-hoje',   'demo-user', 'list',         'Tarefas de hoje', '✅', '{"occurrence_granularity":"date"}', 0),
  ('demo-src-mov',    'demo-user', 'rhythm',       'Movimento',       '🤸', '{"occurrence_granularity":"week","slots_per_day":2}', 1),
  ('demo-src-livros', 'demo-user', 'reading_list', 'Livros',          '📖', '{"occurrence_granularity":"identity"}', 2),
  ('demo-src-now',    'demo-user', 'picker',       'Quando travar',   '🎲', '{}', 3),
  ('demo-src-ancora', 'demo-user', 'note',         'Âncora do dia',   '⚓', '{}', 4);

-- Pertencimento M:N (a mesma fonte pode estar em várias categorias) ---------------------
INSERT INTO source_categories (source_id, category_id, position) VALUES
  ('demo-src-hoje',   'demo-cat-casa',     0),
  ('demo-src-mov',    'demo-cat-corpo',    0),
  ('demo-src-livros', 'demo-cat-leituras', 0),
  ('demo-src-now',    'demo-cat-mente',    0),
  ('demo-src-ancora', 'demo-cat-mente',    1);

-- Itens das fontes itemizadas ----------------------------------------------------------
INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES
  -- list "Tarefas de hoje"
  ('demo-it-hoje-1', 'demo-src-hoje',   'demo-user', 'task',     'Beber água',                 '{}', 0),
  ('demo-it-hoje-2', 'demo-src-hoje',   'demo-user', 'task',     'Responder uma mensagem',     '{}', 1),
  ('demo-it-hoje-3', 'demo-src-hoje',   'demo-user', 'task',     'Arejar o quarto',            '{}', 2),
  -- rhythm "Movimento": slots semanais, sem horário (momento do dia)
  ('demo-it-mov-1',  'demo-src-mov',    'demo-user', 'slot',     'Alongar',                    '{"moment":"manha"}', 0),
  ('demo-it-mov-2',  'demo-src-mov',    'demo-user', 'slot',     'Caminhar',                   '{"moment":"tarde"}', 1),
  -- reading_list "Livros"
  ('demo-it-liv-1',  'demo-src-livros', 'demo-user', 'book',     'Um livro que você gosta',    '{}', 0),
  ('demo-it-liv-2',  'demo-src-livros', 'demo-user', 'book',     'Algo pra reler com calma',   '{}', 1),
  -- picker "Quando travar": pool do NOW (sorteia UMA)
  ('demo-it-now-1',  'demo-src-now',    'demo-user', 'activity', 'Respirar fundo 3 vezes',     '{}', 0),
  ('demo-it-now-2',  'demo-src-now',    'demo-user', 'activity', 'Tomar um copo de água',      '{}', 1),
  ('demo-it-now-3',  'demo-src-now',    'demo-user', 'activity', 'Olhar pela janela 1 minuto', '{}', 2),
  -- note "Âncora do dia": cartão estático
  ('demo-it-anc-1',  'demo-src-ancora', 'demo-user', 'note',     'Nada aqui é obrigatório. Faça o que couber hoje.', '{}', 0);

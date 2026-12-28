-- eutimea — CONTA-MASCOTE COMPLETA (Scott). Aditiva sobre 0002_seed_demo.sql: não mexe no que já
-- existe; só ACRESCENTA as páginas que faltavam pra conta demo ser uma VIDA inteira, não uma
-- amostra (Casa, Estudos, Treino, Tarefas, Agenda + mais Ritmo/Livros). Tudo é dado do usuário
-- (verbatim, locale-agnóstico) — nunca i18n (CONTRACTS §8). IDs fixos 'demo-'.
--
-- DATAS RELATIVAS: planner/agenda guardam OFFSET (payload.dayOffset / config dueOffset); a rota
-- read-only /api/demo/* materializa pra HOJE em tempo de request — assim a conta fica viva em
-- qualquer dia. As marcações de "feito" e as ocorrências da agenda também são sintetizadas lá.

-- Enriquecer o Ritmo existente: hora opcional + um item de tarde ---------------------------------
UPDATE source_items SET payload_json = '{"moment":"manha","time":"07:30"}' WHERE id = 'demo-it-mov-1';
UPDATE source_items SET payload_json = '{"moment":"tarde","time":"18:00"}' WHERE id = 'demo-it-mov-2';
INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES
  ('demo-it-mov-3', 'demo-src-mov', 'demo-user', 'slot', 'Passear com calma', '{"moment":"noite"}', 2);

-- Enriquecer os Livros: autor + estado (o "relendo" é sintetizado na rota) -----------------------
UPDATE source_items SET title = 'O Pequeno Príncipe',   payload_json = '{"author":"Antoine de Saint-Exupéry"}' WHERE id = 'demo-it-liv-1';
UPDATE source_items SET title = 'A Revolução dos Bichos', payload_json = '{"author":"George Orwell"}'          WHERE id = 'demo-it-liv-2';
INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES
  ('demo-it-liv-3', 'demo-src-livros', 'demo-user', 'book', 'Duna',      '{"author":"Frank Herbert"}', 2),
  ('demo-it-liv-4', 'demo-src-livros', 'demo-user', 'book', 'O Hobbit',  '{"author":"J.R.R. Tolkien"}', 3);

-- CASA (cycle): a rotina da casa que cicla -------------------------------------------------------
INSERT INTO sources (id, user_id, type, title, icon, config_json, position) VALUES
  ('demo-src-casa', 'demo-user', 'cycle', 'A casa', '🧹', '{"occurrence_granularity":"date","cycle_weeks":4}', 5);
INSERT INTO source_categories (source_id, category_id, position) VALUES ('demo-src-casa', 'demo-cat-casa', 1);
INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES
  ('demo-it-casa-1', 'demo-src-casa', 'demo-user', 'item', 'Louça',                '{"freq":"diaria","dow":[]}', 0),
  ('demo-it-casa-2', 'demo-src-casa', 'demo-user', 'item', 'Encher o pote d''água', '{"freq":"diaria","dow":[]}', 1),
  ('demo-it-casa-3', 'demo-src-casa', 'demo-user', 'item', 'Tirar o lixo',         '{"freq":"semanal","dow":[1,4]}', 2),
  ('demo-it-casa-4', 'demo-src-casa', 'demo-user', 'item', 'Regar as plantas',     '{"freq":"semanal","dow":[3,0]}', 3),
  ('demo-it-casa-5', 'demo-src-casa', 'demo-user', 'item', 'Trocar a roupa de cama','{"freq":"quinzenal","dow":[6]}', 4),
  ('demo-it-casa-6', 'demo-src-casa', 'demo-user', 'item', 'Faxina pesada',        '{"freq":"mensal","dow":[6]}', 5);

-- ESTUDOS (planner): disciplinas + plano por data (offsets p/ materializar em HOJE) --------------
INSERT INTO sources (id, user_id, type, title, icon, config_json, position) VALUES
  ('demo-src-estudos', 'demo-user', 'planner', 'Estudos', '🎓',
   '{"disciplines":[{"key":"d1","label":"Comportamento canino","color":"var(--cat-1)","deadline":"Prova prática","dueOffset":5},{"key":"d2","label":"Fotografia","color":"var(--cat-3)","deadline":"Entrega do ensaio","dueOffset":12}]}', 6);
INSERT INTO source_categories (source_id, category_id, position) VALUES ('demo-src-estudos', 'demo-cat-mente', 2);
INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES
  ('demo-it-est-1', 'demo-src-estudos', 'demo-user', 'task', 'Revisar reforço positivo',      '{"dayOffset":0,"discipline":"d1"}', 0),
  ('demo-it-est-2', 'demo-src-estudos', 'demo-user', 'task', 'Ler capítulo sobre socialização','{"dayOffset":1,"discipline":"d1"}', 1),
  ('demo-it-est-3', 'demo-src-estudos', 'demo-user', 'task', 'Estudar luz natural',           '{"dayOffset":2,"discipline":"d2"}', 2),
  ('demo-it-est-4', 'demo-src-estudos', 'demo-user', 'task', 'Prova prática — comportamento',  '{"dayOffset":5,"discipline":"d1","exam":true}', 3),
  ('demo-it-est-5', 'demo-src-estudos', 'demo-user', 'task', 'Entregar ensaio fotográfico',   '{"dayOffset":12,"discipline":"d2","exam":true}', 4);

-- TAREFAS (tasks): quadro com seções ------------------------------------------------------------
INSERT INTO sources (id, user_id, type, title, icon, config_json, position) VALUES
  ('demo-src-tarefas', 'demo-user', 'tasks', 'Tarefas', '✔️', '{"sections":["Casa","Pessoal"]}', 7);
INSERT INTO source_categories (source_id, category_id, position) VALUES ('demo-src-tarefas', 'demo-cat-casa', 2);
INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES
  ('demo-it-tar-1', 'demo-src-tarefas', 'demo-user', 'task', 'Comprar ração',       '{"section":"Casa","tone":"foco"}', 0),
  ('demo-it-tar-2', 'demo-src-tarefas', 'demo-user', 'task', 'Marcar banho e tosa', '{"section":"Casa","note":"petshop da esquina\nlevar a carteirinha","state":"active"}', 1),
  ('demo-it-tar-3', 'demo-src-tarefas', 'demo-user', 'task', 'Responder e-mails',   '{"section":"Pessoal","state":"active"}', 2),
  ('demo-it-tar-4', 'demo-src-tarefas', 'demo-user', 'task', 'Organizar as fotos',  '{"section":"Pessoal","state":"active"}', 3);

-- TREINO (workout): modo sequência, academia — 2 sessões com exercícios --------------------------
INSERT INTO sources (id, user_id, type, title, icon, config_json, position) VALUES
  ('demo-src-treino', 'demo-user', 'workout', 'Treino', '🏋️',
   '{"occurrence_granularity":"date","mode":"sequence","modality":"gym"}', 8);
INSERT INTO source_categories (source_id, category_id, position) VALUES ('demo-src-treino', 'demo-cat-corpo', 1);
INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES
  ('demo-it-tre-1', 'demo-src-treino', 'demo-user', 'workout', 'Superior',
   '{"focus":"peito, costas, ombro, braços","entries":[{"id":"e1","name":"Supino reto","sets":3,"repMin":8,"repMax":12,"restSec":90,"rir":2},{"id":"e2","name":"Puxada frontal","sets":3,"repMin":10,"repMax":12,"restSec":90},{"id":"e3","name":"Desenvolvimento","sets":3,"repMin":8,"repMax":10,"restSec":75}]}', 0),
  ('demo-it-tre-2', 'demo-src-treino', 'demo-user', 'workout', 'Inferior',
   '{"focus":"pernas, glúteo, panturrilha","entries":[{"id":"e1","name":"Agachamento","sets":4,"repMin":6,"repMax":10,"restSec":120,"rir":2},{"id":"e2","name":"Cadeira extensora","sets":3,"repMin":12,"repMax":15,"restSec":60},{"id":"e3","name":"Panturrilha em pé","sets":4,"repMin":12,"repMax":20,"restSec":45}]}', 1);

-- AGENDA (calendar): a fonte existe; as ocorrências são sintetizadas (relativas a hoje) na rota ---
INSERT INTO sources (id, user_id, type, title, icon, config_json, position) VALUES
  ('demo-src-agenda', 'demo-user', 'calendar', 'Agenda', '🗓️', '{}', 9);
INSERT INTO source_categories (source_id, category_id, position) VALUES ('demo-src-agenda', 'demo-cat-casa', 3);

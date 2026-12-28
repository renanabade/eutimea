-- 0017 · area_links — caderno e tarefas VINCULADOS por ÁREA (ideia do dono, N17).
--
-- O que muda: uma PASTA do Caderno pode apontar pra uma categoria (life-area), e uma SEÇÃO do
-- quadro de Tarefas idem. Assim a página da Área ganha duas portas quietas ("Caderno desta área"
-- / "Tarefas desta área") que criam-ou-abrem o par vinculado.
--
-- Caderno: coluna nova em note_pages (a árvore do /escrever, migrations/0004). ON DELETE SET NULL
-- é o "cascade calmo": apagar a área SOLTA o vínculo (category_id → NULL) — a pasta e todo o texto
-- FICAM, só perdem a etiqueta. Espelha o ALTER de 0010 (item_flags.source_id) — mesmo padrão da casa.
--
-- Tarefas: o vínculo NÃO ganha coluna. As seções já vivem em sources.config.sections[] (strings) e
-- o item aponta a seção pelo NOME no payload — então o vínculo mora no MESMO lugar, como
-- sources.config.section_links = { "<nome da seção>": "<category_id>" } (JSON, ADITIVO, sem schema).
-- "Cascade calmo" das Tarefas é no LEITOR: um category_id órfão (área apagada) resolve pra nada —
-- a seção fica, sem o ponto/etiqueta. Nunca some.
--
-- ADITIVA (deploy-safety): coluna nullable, default NULL implícito; zero linha reescrita.
-- Princípios travados (0001_init.sql): user_id em toda query; dado do usuário nunca passa por i18n.

PRAGMA foreign_keys = ON;

ALTER TABLE note_pages ADD COLUMN category_id TEXT REFERENCES categories(id) ON DELETE SET NULL;

CREATE INDEX idx_note_pages_category ON note_pages(category_id);

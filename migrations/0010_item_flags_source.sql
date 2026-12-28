-- eutimea — item_flags ganha source_id (ADITIVO). Motivo: compartilhar fontes por-item exige que o
-- MEMBRO leia/escreva as flags (reading_list "relendo/destaque", workout carga/duração/nota, list
-- "destaque"). Hoje item_flags só tem source_key TEXT, então a leitura por fonte-compartilhada só
-- daria via LIKE frágil. Com source_id: a query de flags por fonte fica limpa (WHERE source_id IN
-- (minhas + compartilhadas comigo)) e o DELETE da fonte passa a cascatear as flags.
-- Zero perda: coluna nova NULLABLE + backfill derivando do próprio source_key (parte antes do 1º '|').

ALTER TABLE item_flags ADD COLUMN source_id TEXT REFERENCES sources(id) ON DELETE CASCADE;

-- backfill: source_id = prefixo de source_key até o 1º separador '|' (shared/keys.ts KEY_SEP).
-- GUARDA: só preenche quando o prefixo aponta pra uma fonte que EXISTE — flags órfãs (de fontes já
-- apagadas cujas flags não cascatearam) ficam com source_id NULL (o FK aceita NULL), em vez de violar
-- a constraint. Sem a guarda, dados reais de produção com refs órfãs quebravam a migration (achado no deploy).
UPDATE item_flags
SET source_id = substr(source_key, 1, instr(source_key, '|') - 1)
WHERE source_id IS NULL AND instr(source_key, '|') > 0
  AND substr(source_key, 1, instr(source_key, '|') - 1) IN (SELECT id FROM sources);

CREATE INDEX IF NOT EXISTS idx_item_flags_source ON item_flags(source_id);

-- 0020: o vínculo de Caderno passa a ser da FONTE, não da Área.
-- Decisão do autor (2026-07-26): "só na fonte mesmo, não tem necessidade de ser com área —
-- vai ficar com opção demais". Dentro de uma fonte (ex.: Academia) existem dois botões:
-- Caderno e Tarefas. Um toque cria o vínculo e abre; com vínculo, o mesmo botão é o atalho.
--
-- ADITIVA: `category_id` (0017) FICA. Quem já tem pasta vinculada a uma área continua
-- exatamente como está — só a porta de CRIAR saiu da área. Sem FK de propósito: fonte
-- apagada deixa o vínculo órfão e o leitor resolve pra nada (mesmo "cascade calmo" da área).
ALTER TABLE note_pages ADD COLUMN source_id TEXT;
CREATE INDEX IF NOT EXISTS idx_note_pages_source ON note_pages(source_id);

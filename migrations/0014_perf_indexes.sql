-- 0014_perf_indexes.sql — índices que faltavam pra queries reais já existentes no worker.
-- Aditivo puro: nenhuma tabela nova, nenhuma coluna nova, só CREATE INDEX. Cada um abaixo
-- cobre uma query confirmada por grep — não é indexação especulativa de toda FK/coluna.

-- 1) share_invites / note_invites: o teto "links vivos por usuário" (anti-spam de link,
--    LIMITS.liveInvitesPerUser) conta `WHERE created_by = ?1 AND source_id/note_page_id != ?2
--    AND expires_at > ?3` a cada (re)criação de convite (worker/routes/share.ts:47,
--    worker/routes/writing.ts:226). Sem índice em created_by essa contagem varre a tabela
--    INTEIRA — de TODOS os usuários — porque só existe índice em source_id/note_page_id
--    (0007/0012). A mesma coluna também filtra a limpeza na exclusão de conta
--    (worker/routes/auth.ts:283). (created_by, expires_at) casa igualdade + faixa da própria
--    query num único seek. NÃO indexamos source_items.created_by: só aparece em UPDATE de
--    exclusão de conta (auth.ts:292), caminho frio e fora do escopo pedido (convites).
CREATE INDEX idx_share_invites_created_by ON share_invites(created_by, expires_at);
CREATE INDEX idx_note_invites_created_by  ON note_invites(created_by, expires_at);

-- 2) completion_log: hidrata toda página que consulta "o que já foi feito" — o Today
--    (scope "") já cai em idx_completion_user; quem sente falta de índice é a consulta por
--    PERÍODO (worker/routes/completion.ts, GET /completion, scope_key prefixado) usada pelas
--    páginas-fonte de granularidade date/week (dia do Ritmo, semana do Ritmo — SourcePage.tsx
--    `scopePrefix`): `WHERE done = 1 AND scope_key LIKE <prefixo>||'%' AND user_id = ?`. Sem
--    scope_key no índice, cada carga varre TODO o histórico do usuário (que nunca é apagado —
--    CONTRACTS §4) só pra filtrar um dia/semana. (user_id, scope_key) deixa o SQLite resolver
--    a igualdade + a faixa do prefixo num seek só (o código do worker foi ajustado junto pra
--    ligar o padrão LIKE como parâmetro inteiro, não `?1 || '%'`, que impede essa otimização).
CREATE INDEX idx_completion_user_scope ON completion_log(user_id, scope_key);

-- Estatísticas contam para toda conta desde o início, não a partir da 0081 nem da assinatura.
-- A 0081 só passou a espelhar conclusões novas; aqui entram as marcas que já existiam no
-- completion_log. Só estrutura (chave, fonte, tipo, instante): nenhum texto é copiado.
-- Aditiva e idempotente: uma marca já espelhada pelos gatilhos não é tocada.
INSERT OR IGNORE INTO statistics_completion_state(source_key,user_id,source_id,source_type,scope_key,completed_at,active)
  SELECT l.source_key,l.user_id,l.source_id,s.type,l.scope_key,l.completed_at,1
  FROM completion_log l JOIN sources s ON s.id=l.source_id
  WHERE l.done=1 AND l.completed_at IS NOT NULL;

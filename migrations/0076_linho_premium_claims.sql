-- 0076 · LINHO PASSA A SER PREMIUM (2026-09-22).
--
-- `neutro` é a chave histórica do Linho. Quem já usava o tema conserva acesso permanente;
-- contas novas passam a encontrá-lo no catálogo Premium. A migration roda antes do deploy do
-- novo gate para não deixar ninguém temporariamente sem o próprio tema.
--
-- A operação é aditiva e idempotente: a UNIQUE(user_id, theme) absorve claims já existentes.

PRAGMA foreign_keys = ON;

INSERT OR IGNORE INTO theme_claims (id, user_id, theme, origin)
SELECT
  'theme-claim-neutro:' || u.id,
  u.id,
  'neutro',
  'pre_paywall'
FROM users u
WHERE u.theme = 'neutro';

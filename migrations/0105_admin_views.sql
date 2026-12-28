-- Views de leitura para as perguntas de operação (quantas contas, quem é Premium, quem usou). Não
-- guardam nada e o app não as lê: existem para que "quantos Premium?" ou "quantos usaram esta
-- semana?" tenham UMA resposta, com a mesma regra do código.
-- Datas em UTC, como last_seen_on e product_metric_events.
--
-- Armadilhas que elas escondem: users.plan é legado e diz 'free' para todo mundo; o Premium vem de
-- entitlements (chave histórica 'ai:assistant', PLAN_KEY em worker/lib/entitlements.ts) ou de
-- native_subscriptions ativa, como em featureMap. Conta interna ou demo nunca entra na conta.

-- Uma linha por conta com Premium em vigor agora. pagante = Stripe ou loja; o resto é cortesia
-- (admin, manual) e não é receita. ate NULL = sem fim.
CREATE VIEW v_premium AS
WITH direitos AS (
  SELECT user_id, CASE source WHEN 'billing' THEN 'stripe' ELSE COALESCE(source, 'manual') END AS origem, expires_at AS ate
  FROM entitlements
  WHERE key = 'ai:assistant' AND (expires_at IS NULL OR expires_at > datetime('now'))
  UNION ALL
  SELECT user_id, 'loja_' || store, expires_at
  FROM native_subscriptions
  WHERE status = 'active' AND datetime(expires_at) > datetime('now')
)
SELECT d.user_id,
  (u.is_internal = 0 AND u.is_demo = 0) AS externa,
  MAX(d.origem = 'stripe' OR d.origem LIKE 'loja\_%' ESCAPE '\') AS pagante,
  group_concat(DISTINCT d.origem) AS origens,
  CASE WHEN SUM(d.ate IS NULL) > 0 THEN NULL ELSE MAX(d.ate) END AS ate
FROM direitos d JOIN users u ON u.id = d.user_id
GROUP BY d.user_id;

-- Um sinal de uso por conta externa e dia. 'abriu' vem do GET /me (confiável a partir de
-- 2026-11-02; antes quase nenhuma abertura era gravada). 'marcou' vem do completion_log e tem
-- histórico, mas não cobre Leitura, Caderno nem Financeiro.
CREATE VIEW v_uso AS
SELECT m.user_id, m.occurred_on AS dia, 'abriu' AS sinal
FROM product_metric_events m JOIN users u ON u.id = m.user_id
WHERE m.event = 'app_open' AND u.is_internal = 0 AND u.is_demo = 0
UNION
SELECT c.user_id, date(c.completed_at), 'marcou'
FROM completion_log c JOIN users u ON u.id = c.user_id
WHERE c.done = 1 AND c.completed_at IS NOT NULL AND u.is_internal = 0 AND u.is_demo = 0;

-- Contas externas ativas por dia. Para um período ("últimos 7 dias") não some os dias: conte
-- user_id distintos em v_uso.
CREATE VIEW v_uso_diario AS
SELECT dia,
  COUNT(DISTINCT user_id) AS ativas,
  COUNT(DISTINCT CASE WHEN sinal = 'abriu' THEN user_id END) AS abriram,
  COUNT(DISTINCT CASE WHEN sinal = 'marcou' THEN user_id END) AS marcaram
FROM v_uso
GROUP BY dia;

-- Uma linha por conta, com o que se pergunta dela. Filtre externa = 1 para números de produto.
CREATE VIEW v_contas AS
SELECT u.id AS user_id,
  date(u.created_at) AS cadastro,
  (u.is_internal = 0 AND u.is_demo = 0) AS externa,
  (p.user_id IS NOT NULL) AS premium,
  COALESCE(p.pagante, 0) AS pagante,
  p.origens AS premium_origens,
  u.last_seen_on AS ultimo_acesso,
  (SELECT MAX(date(c.completed_at)) FROM completion_log c WHERE c.user_id = u.id AND c.done = 1) AS ultima_marca,
  u.locale AS idioma,
  u.region AS regiao
FROM users u LEFT JOIN v_premium p ON p.user_id = u.id;

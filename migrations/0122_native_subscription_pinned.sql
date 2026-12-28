-- Conta de demonstração da revisão da Apple com assinatura expirada (App Review, #144).
--
-- `pinned = 1` trava a linha: a leitura do RevenueCat (sync, webhook e reconciliação) não a
-- sobrescreve nem a reativa (worker/lib/nativePurchases.ts). É o que mantém a conta demo no estado
-- "expirada" mesmo que alguém compre no sandbox com ela.
ALTER TABLE native_subscriptions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;

-- Idempotente e sem efeito quando a conta não existe: cria ou atualiza a linha da conta demo como
-- expirada, plano mensal da App Store, vencida no passado. O e-mail não é segredo; a senha da conta
-- nunca fica no repositório.
INSERT INTO native_subscriptions (user_id, status, store, product_id, expires_at, pinned)
SELECT DISTINCT user_id, 'expired', 'app_store', 'com.eutimea.premium.monthly', '2026-10-01T00:00:00.000Z', 1
FROM auth_identities
WHERE lower(email) = 'review-expired@interno.test' OR lower(provider_uid) = 'review-expired@interno.test'
ON CONFLICT(user_id) DO UPDATE SET
  status = 'expired', store = 'app_store', product_id = 'com.eutimea.premium.monthly',
  expires_at = '2026-10-01T00:00:00.000Z', pinned = 1, last_checked_at = datetime('now');

-- País de preço da conta (#67). Definido no cadastro pelo IP, fuso e idioma; o aparelho não o
-- reescreve. A faixa cobrada pela Stripe segue o país do cartão, guardado na assinatura.
ALTER TABLE users ADD COLUMN price_country TEXT;
ALTER TABLE billing_subscriptions ADD COLUMN card_country TEXT;

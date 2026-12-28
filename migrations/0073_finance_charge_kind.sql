-- Contas recorrentes e cobranças únicas deixam de ser classificadas obrigatoriamente como
-- assinatura. O padrão preserva integralmente os registros existentes e clientes antigos.
ALTER TABLE finance_subscriptions
  ADD COLUMN charge_kind TEXT NOT NULL DEFAULT 'subscription'
  CHECK (charge_kind IN ('bill', 'subscription'));

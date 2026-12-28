-- Última cobrança de uma recorrente: parcelas no cartão e contratos com fim. NULL = sem fim.
-- Aditiva; registros existentes continuam sem fim e o Worker não cita a coluna na criação.
ALTER TABLE finance_subscriptions ADD COLUMN ends_on TEXT;

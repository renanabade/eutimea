-- Compra parcelada guarda o total (#60, B1): amount_cents é a parcela e a última leva os centavos
-- que sobram. NULL nas recorrentes comuns e nas parceladas antigas, que seguem como estavam.
ALTER TABLE finance_subscriptions ADD COLUMN total_cents INTEGER;

-- O histórico viaja no mesmo documento sincronizado. Não cria saída nem altera saldo.
ALTER TABLE finance_subscriptions ADD COLUMN paid_charges TEXT NOT NULL DEFAULT '[]';

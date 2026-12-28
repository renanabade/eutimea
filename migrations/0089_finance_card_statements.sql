-- Fatura por mês de vencimento: valor informado e data do pagamento, no documento sincronizado do
-- cartão. Não cria movimentação, não altera saldo e preserva os registros existentes.
ALTER TABLE finance_accounts ADD COLUMN statements TEXT NOT NULL DEFAULT '[]';

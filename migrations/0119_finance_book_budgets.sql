-- Orçamento mensal por categoria (shared/finance/budget.ts). Tabela própria, fora do documento do
-- livro na sincronização: clientes antigos validam o livro com schema estrito e recusariam um campo
-- novo. Um limite em centavos por categoria de gasto, na moeda do livro. Só números.
CREATE TABLE finance_book_budgets (
  book_id TEXT PRIMARY KEY REFERENCES finance_books(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  budgets_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_finance_book_budgets_user ON finance_book_budgets(user_id);

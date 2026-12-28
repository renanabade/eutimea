-- 0051 · FINANCEIRO V3 — contas, cartões, movimentações e financeiros separados (2026-09-03).
--
-- O V1 (0050) respondia UMA pergunta: o que volta a cobrar no cartão. O V3 responde a pergunta
-- que vem logo depois dela e que a assinatura sozinha não alcança: quanto eu tenho, quanto entrou,
-- quanto saiu e para onde foi. Continua sendo cadastro à mão — não há Open Finance, leitura de
-- extrato, sincronização com banco nem conselho sobre dinheiro, e nenhuma coluna aqui existe para
-- isso.
--
-- AS TABELAS E POR QUE CADA UMA:
--
--   finance_books        — um "Financeiro" é um universo fechado: contas, cartões, movimentações e
--                          assinaturas de um livro nunca se misturam com as de outro. É o que
--                          separa Pessoal de Empresa sem inventar conta de usuário nova. A MOEDA
--                          mora aqui, não no usuário: um livro de viagem em EUR ao lado do
--                          pessoal em BRL é o caso real, e `users.currency` continua sendo só o
--                          padrão de quem nasce.
--   finance_accounts     — conta E cartão na mesma tabela, separados por `kind`. São a mesma
--                          coisa do ponto de vista de uma movimentação ("de onde saiu"), e
--                          diferentes só em como viram número: conta tem saldo, cartão tem fatura
--                          em aberto e limite. Duas tabelas obrigariam todo JOIN a perguntar
--                          "qual das duas?".
--   finance_transactions — saída, entrada e transferência. Uma linha, três sentidos.
--   (0050) finance_subscriptions ganha `book_id`, `account_id` e `category`.
--
-- POR QUE TRANSFERÊNCIA É UM TIPO, E NÃO DUAS LINHAS: pagar a fatura do cartão é mover dinheiro
-- de lugar, não gastar de novo. Como par de linhas (saída aqui, entrada ali) ela apareceria no
-- "gastou no mês" e contaria o mesmo gasto duas vezes — a compra no crédito já contou quando
-- aconteceu. Uma linha com `account_id` e `dest_account_id` torna esse erro impossível de
-- cometer por descuido: o somatório de gastos filtra `kind='expense'` e pronto.
--
-- CIFRA (docs/ENCRYPTION.md): tudo que é texto que a pessoa escreveu é Classe C — nome do livro, nome
-- e instituição da conta, contraparte e observação da movimentação. O que fica em claro é o que
-- precisa somar, agrupar e ordenar no SQL: valor, moeda, data, tipo, categoria. É a mesma
-- fronteira de 0050, pelo mesmo motivo — soma de dinheiro é o número que a pessoa confere.
--
-- CATEGORIA É CHAVE NOSSA, não texto da pessoa: 'food', 'home', 'transport'… A tela traduz nos 6
-- idiomas e o SQL agrupa. Por isso ela fica em claro sem ferir a cifra — não é conteúdo do
-- usuário, é uma escolha num menu fechado (shared/schemas.ts).
--
-- NUNCA GUARDAR DADO DE CARTÃO. `last4` são QUATRO dígitos para a pessoa reconhecer o próprio
-- cartão numa lista, e é o teto: não existe coluna para PAN, CVV ou validade, e nenhuma deve
-- nascer. `institution` é texto livre ("Nubank"), cifrado como qualquer outro.
--
-- amount_cents é INTEIRO em toda parte. Dinheiro em ponto flutuante soma errado.
--
-- ADITIVA: três tabelas novas e três colunas novas com DEFAULT NULL em 0050. Nenhuma linha
-- existente é reescrita, nenhuma coluna some. As assinaturas que já existem ficam com
-- `book_id` NULL e o worker as adota no livro padrão na primeira leitura — expand agora,
-- contract nunca, porque NULL aqui tem significado ("ainda não foi adotada").
--
-- ATENÇÃO ao harness de teste: ele sobe D1 VAZIO. Esta migration passa verde sem provar nada
-- sobre dado existente; quem prova é tests/finance.test.ts, que semeia antes de exercitar.

PRAGMA foreign_keys = ON;

-- ── O livro ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE finance_books (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  -- Classe C. Vazio nos dois = o livro padrão, que a tela nomeia no idioma da pessoa em vez de
  -- gravar "Pessoal" em português na conta de quem usa o app em alemão.
  name        TEXT NOT NULL DEFAULT '',
  name_enc    TEXT,
  enc         INTEGER NOT NULL DEFAULT 0,

  currency    TEXT NOT NULL,                  -- ISO-4217; uma moeda por livro
  is_default  INTEGER NOT NULL DEFAULT 0,     -- o que adota assinatura órfã e abre por primeiro
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_finance_books_user ON finance_books(user_id, position);

-- ── Contas e cartões ────────────────────────────────────────────────────────────────────
CREATE TABLE finance_accounts (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id         TEXT NOT NULL REFERENCES finance_books(id) ON DELETE CASCADE,

  -- Classe C
  name            TEXT NOT NULL DEFAULT '',
  name_enc        TEXT,
  institution     TEXT NOT NULL DEFAULT '',
  institution_enc TEXT,
  enc             INTEGER NOT NULL DEFAULT 0,

  kind            TEXT NOT NULL,              -- 'checking' | 'savings' | 'cash' | 'card'
  last4           TEXT,                       -- 4 dígitos, e é o TETO do que se guarda de cartão
  opening_cents   INTEGER NOT NULL DEFAULT 0, -- saldo no dia em que a conta entrou no app
  limit_cents     INTEGER,                    -- só cartão; NULL = sem limite informado
  closing_day     INTEGER,                    -- só cartão; 1..31
  due_day         INTEGER,                    -- só cartão; 1..31
  pay_from_id     TEXT,                       -- conta padrão pra pagar a fatura (outra linha daqui)
  color           TEXT,                       -- 1..6, o índice da paleta da tela
  archived        INTEGER NOT NULL DEFAULT 0, -- some da tela, o histórico fica
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_finance_accounts_book ON finance_accounts(user_id, book_id, archived, position);

-- ── Movimentações ───────────────────────────────────────────────────────────────────────
CREATE TABLE finance_transactions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id         TEXT NOT NULL REFERENCES finance_books(id) ON DELETE CASCADE,

  -- Classe C
  party           TEXT NOT NULL DEFAULT '',   -- "Mercado", "Uber", "Salário da empresa"
  party_enc       TEXT,
  note            TEXT NOT NULL DEFAULT '',
  note_enc        TEXT,
  enc             INTEGER NOT NULL DEFAULT 0,

  kind            TEXT NOT NULL,              -- 'expense' | 'income' | 'transfer'
  amount_cents    INTEGER NOT NULL,
  occurred_on     TEXT NOT NULL,              -- 'YYYY-MM-DD'
  -- de onde saiu / onde entrou. ON DELETE CASCADE: apagar a conta apaga o histórico dela, e a
  -- tela avisa disso antes — arquivar é o caminho de quem quer manter o passado.
  account_id      TEXT NOT NULL REFERENCES finance_accounts(id) ON DELETE CASCADE,
  dest_account_id TEXT REFERENCES finance_accounts(id) ON DELETE CASCADE, -- só transferência
  category        TEXT,                       -- chave fechada nossa; NULL em transferência
  -- a recorrência NÃO materializa meses futuros: guarda só o ritmo e a próxima data, e a tela
  -- mostra isso em "próximas cobranças". Gravar 12 linhas de aluguel que ainda não aconteceram
  -- seria inventar histórico.
  repeat_period   TEXT,                       -- NULL | 'weekly' | 'monthly' | 'annual'
  repeat_next     TEXT,                       -- 'YYYY-MM-DD'
  subscription_id TEXT REFERENCES finance_subscriptions(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
-- a tela lê sempre um mês de um livro, em ordem de data decrescente; e a soma por conta varre
-- tudo de uma conta. Os dois índices cobrem as duas leituras.
CREATE INDEX idx_finance_tx_month ON finance_transactions(user_id, book_id, occurred_on);
CREATE INDEX idx_finance_tx_account ON finance_transactions(user_id, account_id);

-- ── A assinatura entra no livro ─────────────────────────────────────────────────────────
-- DEFAULT NULL nas três: é o que permite ADD COLUMN sem reescrever linha, e NULL em `book_id`
-- tem significado — "ainda não adotada pelo livro padrão".
ALTER TABLE finance_subscriptions ADD COLUMN book_id TEXT;
ALTER TABLE finance_subscriptions ADD COLUMN account_id TEXT;
ALTER TABLE finance_subscriptions ADD COLUMN category TEXT;

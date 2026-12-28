-- 0050 · FINANCEIRO V1 — assinaturas recorrentes (2026-09-03).
--
-- A primeira feature paga além do Assistente. Escopo deliberadamente estreito: o que volta a
-- cobrar no cartão, cadastrado à mão. Nada de Open Finance, leitura de extrato, orçamento ou
-- despesa avulsa — essas coisas ficaram fora de propósito, não por falta de tempo.
--
-- POR QUE TABELA PRÓPRIA e não uma `source`: uma assinatura não é item de rotina. Como fonte, ela
-- apareceria na galeria, disputaria lugar no Hoje e herdaria o motor de ocorrência, que não tem
-- nada a ver com "cobra dia 12 todo mês". O Financeiro é uma seção, não uma fonte.
--
-- CIFRA (docs/ENCRYPTION.md): `name`, `card_label` e `note` são conteúdo do usuário — Classe C. Cada um
-- tem sua coluna cifrada e o mesmo `enc` que o resto do app usa, com AAD (tabela, id, campo). O
-- que NÃO é cifrado é o que precisa somar e ordenar no SQL: valor, moeda, periodicidade, data.
--
-- NUNCA GUARDAR DADO DE CARTÃO. `card_label` é APELIDO livre — "Nubank", "Visa final 42". Não há
-- validação de PAN, não há máscara de cartão, não há inferência: se a pessoa digitar um número
-- completo, ele é texto que ela escreveu, cifrado como qualquer outro. Nenhuma coluna aqui existe
-- para número, CVV ou validade, e nenhuma deve nascer.
--
-- amount_cents é INTEIRO. Dinheiro em ponto flutuante soma errado, e soma errada em tela de
-- dinheiro é a única coisa que a pessoa confere com atenção.
--
-- next_charge é 'YYYY-MM-DD' NULLABLE: a pessoa pode cadastrar uma assinatura sem saber a próxima
-- data, e obrigá-la a inventar uma seria pior que não ter o campo.
--
-- ADITIVA: tabela nova, zero linha existente tocada.

PRAGMA foreign_keys = ON;

CREATE TABLE finance_subscriptions (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  -- Classe C (cifrados quando a KEK está presente; claro fica vazio, como no resto do app)
  name           TEXT NOT NULL DEFAULT '',
  name_enc       TEXT,
  card_label     TEXT NOT NULL DEFAULT '',
  card_label_enc TEXT,
  note           TEXT NOT NULL DEFAULT '',
  note_enc       TEXT,
  enc            INTEGER NOT NULL DEFAULT 0,

  -- o que precisa somar/ordenar no SQL fica em claro
  amount_cents   INTEGER NOT NULL,
  currency       TEXT NOT NULL,
  period         TEXT NOT NULL,                     -- 'monthly' | 'annual'
  next_charge    TEXT,                              -- 'YYYY-MM-DD' | NULL
  active         INTEGER NOT NULL DEFAULT 1,        -- cancelada continua existindo (histórico)

  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- toda leitura é escopada por user_id (CONTRACTS §9); a ordenação natural da tela é por próxima
-- cobrança, então o índice cobre os dois.
CREATE INDEX idx_finance_subs_user ON finance_subscriptions(user_id, active, next_charge);

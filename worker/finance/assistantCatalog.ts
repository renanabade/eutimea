// Isolated catalog: contracts for the model and the Worker, without D1, encryption or executors.
import { z } from "zod";
import {
  CURRENCY_CODES,
  FINANCE_ACCOUNT_KINDS,
  FINANCE_CATEGORIES,
  FINANCE_PERIODS,
  FINANCE_CHARGE_KINDS,
  FINANCE_REPEATS,
  FINANCE_TX_KINDS,
  createAccountSchema,
  createBookSchema,
  createSubscriptionSchema,
  createTransactionSchema,
  updateAccountSchema,
  updateBookSchema,
  updateSubscriptionSchema,
  updateTransactionSchema,
} from "../../shared/finance/contracts";
import type { AssistantCapabilityMetadata, AssistantToolDefinition } from "../lib/assistantCapabilityRegistry";
import { isoDateStr } from "../../shared/dateSchema";
import { MAX_INSTALLMENTS } from "../../shared/finance/operations";

const idSchema = z.string().uuid();
const deleteSchema = z.object({ id: idSchema }).strict();
const MONTH_PATTERN = "^\\d{4}-(0[1-9]|1[0-2])$";
const monthSchema = z.string().regex(new RegExp(MONTH_PATTERN));
const centsSchema = z.number().int().min(0).max(100_000_000);

export const financeCapabilitySchemas = {
  finance_list_books: z.object({}).strict(),
  finance_get_overview: z
    .object({
      book: idSchema,
      month: z.string().regex(new RegExp(MONTH_PATTERN)),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  finance_list_subscriptions: z.object({}).strict(),
  finance_create_book: createBookSchema.strict(),
  finance_update_book: updateBookSchema.extend({ id: idSchema }).strict(),
  finance_delete_book: deleteSchema,
  finance_create_account: createAccountSchema.strict(),
  finance_update_account: updateAccountSchema.extend({ id: idSchema }).strict(),
  finance_delete_account: deleteSchema,
  finance_create_transaction: createTransactionSchema.strict(),
  finance_update_transaction: updateTransactionSchema.extend({ id: idSchema }).strict(),
  finance_delete_transaction: deleteSchema,
  finance_create_subscription: createSubscriptionSchema.strict(),
  finance_update_subscription: updateSubscriptionSchema.extend({ id: idSchema }).strict(),
  finance_delete_subscription: deleteSchema,
  // Without a book, the default one applies: an ordinary expense needs no prior read.
  finance_log_expense: z
    .object({
      book: idSchema.optional(),
      amount_cents: centsSchema.min(1),
      occurred_on: isoDateStr,
      party: z.string().min(1).max(120),
      card_id: idSchema.nullable().optional(),
      installments: z.number().int().min(1).max(MAX_INSTALLMENTS).optional(),
      category: z.enum(FINANCE_CATEGORIES).nullable().optional(),
      note: z.string().max(400).nullable().optional(),
    })
    .strict(),
  finance_log_income: z
    .object({
      book: idSchema.optional(),
      amount_cents: centsSchema.min(1),
      occurred_on: isoDateStr,
      party: z.string().max(120).nullable().optional(),
      note: z.string().max(400).nullable().optional(),
    })
    .strict(),
  finance_mark_charge_paid: z
    .object({
      subscription_id: idSchema,
      month: monthSchema,
      paid: z.boolean(),
      amount_cents: centsSchema.optional(),
    })
    .strict(),
  finance_set_card_statement: z
    .object({
      account_id: idSchema,
      month: monthSchema,
      amount_cents: centsSchema.nullable().optional(),
      paid: z.boolean().optional(),
      paid_on: isoDateStr.optional(),
    })
    .strict(),
};

// Hand-written JSON Schema. Constants and spreads keep the static inventory readable; the registry checks
// keys/required, and the tests cover limits and nullability.
const UUID = { type: "string", format: "uuid" } as const;
const NULLABLE_UUID = { ...UUID, type: ["string", "null"] } as const;
const CENTS = {
  type: "integer",
  minimum: 0,
  maximum: 100_000_000,
  description: "Centavos inteiros na moeda do livro; 1234 = 12,34.",
} as const;
const CURRENCY = {
  type: "string",
  enum: CURRENCY_CODES,
  description: "Moeda de exibição; alterar não converte valores.",
} as const;
// isoDateStr requires a real date and, through the Date.UTC check, rejects years 0000–0099.
const DATE = {
  type: "string",
  format: "date",
  pattern: "^(?!00)\\d{4}-\\d{2}-\\d{2}$",
  description: "Data real do calendário, YYYY-MM-DD.",
} as const;
const NULLABLE_DATE = { ...DATE, type: ["string", "null"] } as const;
const CATEGORY = {
  type: ["string", "null"],
  enum: [...FINANCE_CATEGORIES, null],
  description:
    "Chave fixa em inglês: alimentação=food, moradia=home, transporte=transport. Nome do gasto/estabelecimento vai em party, nunca aqui.",
} as const;
const NOTE = { type: ["string", "null"], maxLength: 400 } as const;
const DAY = { type: ["integer", "null"], minimum: 1, maximum: 31 } as const;
const BOOK_FIELDS = {
  name: { type: "string", minLength: 1, maxLength: 60 },
  currency: CURRENCY,
} as const;
// book_id exists only when creating an account/transaction; PATCH does not change the book.
const ACCOUNT_FIELDS = {
  kind: { type: "string", enum: FINANCE_ACCOUNT_KINDS },
  name: { type: "string", minLength: 1, maxLength: 60 },
  institution: { type: ["string", "null"], maxLength: 60 },
  last4: {
    type: ["string", "null"],
    pattern: "^\\d{4}$",
    description: "Só os quatro últimos dígitos; nunca número completo, CVV ou validade.",
  },
  opening_cents: {
    type: "integer",
    minimum: -100_000_000,
    maximum: 100_000_000,
    description: "Saldo inicial em centavos; pode ser negativo.",
  },
  limit_cents: { ...CENTS, type: ["integer", "null"] },
  closing_day: DAY,
  due_day: DAY,
  pay_from_id: NULLABLE_UUID,
  color: { type: ["string", "null"], pattern: "^[1-6]$" },
  archived: { type: "boolean", description: "Arquivar preserva a conta e seu histórico." },
  statements: {
    type: "array",
    maxItems: 240,
    description:
      "Só cartão: faturas por mês de vencimento, {month YYYY-MM, amount_cents informado ou null para a soma lançada, paid_on ou null}. Enviar a lista inteira; pagar não muda o valor.",
  },
} as const;
const TRANSACTION_FIELDS = {
  kind: { type: "string", enum: FINANCE_TX_KINDS },
  amount_cents: CENTS,
  occurred_on: DATE,
  account_id: UUID,
  dest_account_id: {
    ...NULLABLE_UUID,
    description: "Transferência exige destino diferente da origem, no mesmo livro.",
  },
  category: CATEGORY,
  party: {
    type: ["string", "null"],
    maxLength: 120,
    description:
      "Nome do gasto, recebimento ou estabelecimento conforme a pessoa escreveu; por exemplo Almoço. Não é a categoria.",
  },
  note: NOTE,
  repeat_period: { type: ["string", "null"], enum: [...FINANCE_REPEATS, null] },
  repeat_next: NULLABLE_DATE,
  subscription_id: NULLABLE_UUID,
} as const;
const SUBSCRIPTION_FIELDS = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  amount_cents: { ...CENTS, description: "Centavos inteiros na moeda da assinatura, por período; sem conversão." },
  currency: CURRENCY,
  period: { type: "string", enum: FINANCE_PERIODS },
  charge_kind: {
    type: "string",
    enum: FINANCE_CHARGE_KINDS,
    description: "bill para conta a pagar; subscription para serviço contratado.",
  },
  next_charge: {
    ...NULLABLE_DATE,
    description:
      "Data de referência: dia do mês da cobrança (mensal/semanal), data do ano (anual) ou vencimento (única). Não avança ao pagar.",
  },
  card_label: {
    type: ["string", "null"],
    maxLength: 60,
    description: "Apelido do cartão dado pela pessoa; nunca dados completos do cartão.",
  },
  note: NOTE,
  active: { type: "boolean" },
  book_id: {
    ...NULLABLE_UUID,
    description:
      "null seleciona o livro padrão. No PATCH, omitir preserva o livro; mudar exige conta compatível e não move o histórico ligado.",
  },
  account_id: NULLABLE_UUID,
  category: CATEGORY,
  paid_charges: {
    type: "array",
    maxItems: 240,
    description: "Prefira finance_mark_charge_paid; reescrever a lista inteira apaga meses omitidos.",
  },
  ends_on: { ...NULLABLE_DATE, description: "Última cobrança: parcelas ou contrato com fim. null = sem fim." },
  total_cents: {
    type: ["integer", "null"],
    minimum: 0,
    maximum: 100_000_000,
    description:
      "Total de uma compra parcelada; amount_cents é a parcela e a última leva os centavos que sobram. Prefira finance_log_expense com installments.",
  },
} as const;
const NO_ARGS = { type: "object", properties: {}, required: [], additionalProperties: false } as const;
const DELETE_ARGS = {
  type: "object",
  properties: { id: UUID },
  required: ["id"],
  additionalProperties: false,
} as const;

export const financeToolDefinitions = [
  {
    type: "function",
    function: {
      name: "finance_list_books",
      description:
        "Lista os livros financeiros da pessoa com UUID e moeda. Use para resolver o livro antes de consultar ou escrever; moedas de livros diferentes não são convertidas.",
      parameters: NO_ARGS,
    },
  },
  {
    type: "function",
    function: {
      name: "finance_get_overview",
      description:
        "Lê um livro e mês: totais mensais completos em centavos, movimentações paginadas e todas as contas e assinaturas do livro. month é o que a tela mostra: quanto sai no mês (recorrentes fora do cartão, faturas e gastos sem cartão), quanto já foi pago, quanto falta, faturas por cartão e status de cada cobrança. Recorrente no cartão entra na fatura; pagar fatura é statements.paid_on do cartão, pagar cobrança fora do cartão é paid_charges. Saldos usam todo o histórico; totais não se limitam à página.",
      parameters: {
        type: "object",
        properties: {
          book: UUID,
          month: { type: "string", pattern: MONTH_PATTERN },
          offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        required: ["book", "month"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_list_subscriptions",
      description:
        "Lista todas as assinaturas financeiras da pessoa, ativas e inativas, com moeda e valor em centavos por período. Não recebe filtros; não gera cobranças ou lançamentos futuros.",
      parameters: NO_ARGS,
    },
  },
  {
    type: "function",
    function: {
      name: "finance_create_book",
      description:
        "Cria um livro financeiro explicitamente pedido, com nome da pessoa e moeda própria; não converte valores entre moedas.",
      parameters: {
        type: "object",
        properties: BOOK_FIELDS,
        required: ["name", "currency"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_update_book",
      description:
        "Altera nome e/ou moeda de um livro existente por pedido explícito. Alterar moeda não converte os centavos já gravados; campos ausentes são preservados.",
      parameters: {
        type: "object",
        properties: { id: UUID, ...BOOK_FIELDS },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_delete_book",
      description:
        "Apaga permanentemente o livro e suas contas, movimentações e assinaturas vinculadas em cascata. Exige pedido explícito de exclusão; o último livro não pode ser apagado.",
      parameters: DELETE_ARGS,
    },
  },
  {
    type: "function",
    function: {
      name: "finance_create_account",
      description:
        "Cria conta ou cartão explicitamente pedido em um livro. Saldo inicial e limite são centavos na moeda do livro; cartão aceita apenas final de quatro dígitos.",
      parameters: {
        type: "object",
        properties: { book_id: UUID, ...ACCOUNT_FIELDS },
        required: ["book_id", "kind", "name"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_update_account",
      description:
        "Altera conta ou cartão por pedido explícito, sem trocar seu livro. archived=true arquiva preservando o histórico; ausente preserva e null limpa campo anulável. Valores em centavos.",
      parameters: {
        type: "object",
        properties: { id: UUID, ...ACCOUNT_FIELDS },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_delete_account",
      description:
        "Apaga permanentemente conta/cartão e movimentações em que é origem ou destino, em cascata; remove vínculos de pagamento e de assinaturas. Exige exclusão explícita; arquivar preserva o histórico.",
      parameters: DELETE_ARGS,
    },
  },
  {
    type: "function",
    function: {
      name: "finance_create_transaction",
      description:
        "Registra movimentação explicitamente pedida em centavos na moeda do livro. Transferência exige contas distintas no mesmo livro e não é despesa nem receita; recorrência é metadado, sem gerar lançamentos futuros.",
      parameters: {
        type: "object",
        properties: { book_id: UUID, ...TRANSACTION_FIELDS },
        required: ["book_id", "kind", "amount_cents", "occurred_on", "account_id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_update_transaction",
      description:
        "Altera uma movimentação por pedido explícito, em centavos e no mesmo livro. Transferência não é despesa; recorrência não gera lançamentos futuros. Ausente preserva, null limpa campo anulável.",
      parameters: {
        type: "object",
        properties: { id: UUID, ...TRANSACTION_FIELDS },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_delete_transaction",
      description:
        "Apaga permanentemente uma movimentação explicitamente indicada e recalcula saldos/totais. Apagar transferência remove os dois lados do movimento; não apaga contas ou assinatura vinculada.",
      parameters: DELETE_ARGS,
    },
  },
  {
    type: "function",
    function: {
      name: "finance_create_subscription",
      description:
        "Cadastra cobrança ou assinatura explicitamente pedida, com centavos, período e moeda. Vínculos e vencimento são opcionais; o cadastro não executa pagamentos.",
      parameters: {
        type: "object",
        properties: SUBSCRIPTION_FIELDS,
        required: ["name", "amount_cents", "currency", "period"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_update_subscription",
      description:
        "Altera cobrança ou assinatura por pedido explícito; active=false desativa o registro local. Ausente preserva e null limpa campo anulável. Não cancela serviço externo nem executa pagamento.",
      parameters: {
        type: "object",
        properties: { id: UUID, ...SUBSCRIPTION_FIELDS },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_delete_subscription",
      description:
        "Apaga permanentemente o cadastro local da assinatura por pedido explícito. Preserva movimentações existentes, removendo só o vínculo; não cancela o serviço externo.",
      parameters: DELETE_ARGS,
    },
  },
  {
    type: "function",
    function: {
      name: "finance_log_expense",
      description:
        "Lança um gasto como a tela faz. Sem card_id vai para Pix, débito ou dinheiro (a conta implícita é criada se faltar); com card_id entra na fatura do cartão. installments>1 no cartão cria parcelas mensais que terminam sozinhas; amount_cents é o valor total da compra, dividido entre as parcelas (os centavos que sobram vão na última). Use em vez de criar conta ou movimentação.",
      parameters: {
        type: "object",
        properties: {
          book: { ...UUID, description: "Livro; omita para o livro padrão." },
          amount_cents: { ...CENTS, minimum: 1 },
          occurred_on: DATE,
          party: {
            type: "string",
            minLength: 1,
            maxLength: 120,
            description: "Descrição como a pessoa escreveu, ex.: Mercado.",
          },
          card_id: { ...NULLABLE_UUID, description: "Conta kind=card do livro, ou null." },
          installments: { type: "integer", minimum: 1, maximum: MAX_INSTALLMENTS },
          category: CATEGORY,
          note: NOTE,
        },
        required: ["amount_cents", "occurred_on", "party"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_log_income",
      description: "Registra uma entrada do mês (salário, freela). Opcional: só quando a pessoa pedir.",
      parameters: {
        type: "object",
        properties: {
          book: { ...UUID, description: "Livro; omita para o livro padrão." },
          amount_cents: { ...CENTS, minimum: 1 },
          occurred_on: DATE,
          party: { type: ["string", "null"], maxLength: 120 },
          note: NOTE,
        },
        required: ["amount_cents", "occurred_on"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_mark_charge_paid",
      description:
        "Marca (paid=true) ou desmarca uma cobrança fora do cartão como paga no mês, sem mexer nos outros meses. amount_cents é o valor deste mês quando veio diferente (luz, água). Cobrança no cartão segue a fatura: use finance_set_card_statement.",
      parameters: {
        type: "object",
        properties: {
          subscription_id: UUID,
          month: { type: "string", pattern: MONTH_PATTERN },
          paid: { type: "boolean" },
          amount_cents: CENTS,
        },
        required: ["subscription_id", "month", "paid"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finance_set_card_statement",
      description:
        "Fatura do cartão que vence no mês: amount_cents informa o valor total (null volta para a soma lançada); paid marca ou desmarca como paga (paid_on padrão hoje). Pagar não diminui o valor.",
      parameters: {
        type: "object",
        properties: {
          account_id: UUID,
          month: { type: "string", pattern: MONTH_PATTERN },
          amount_cents: { ...CENTS, type: ["integer", "null"] },
          paid: { type: "boolean" },
          paid_on: DATE,
        },
        required: ["account_id", "month"],
        additionalProperties: false,
      },
    },
  },
] satisfies AssistantToolDefinition[];

const READ = {
  mutates: false,
  sourceTypes: [],
  risk: "read",
  authorization: "account",
  tier: "operation",
  gate: "domain",
  domains: ["finance"],
} satisfies AssistantCapabilityMetadata;
const WRITE = {
  ...READ,
  mutates: true,
  risk: "common_write",
  authorization: "explicit_write",
} satisfies AssistantCapabilityMetadata;
const DELETE = { ...WRITE, risk: "destructive_write" } satisfies AssistantCapabilityMetadata;
const BOOK_TEXT = { name: "verbatim" } as const;
const ACCOUNT_TEXT = { name: "verbatim", institution: "verbatim" } as const;
const TRANSACTION_TEXT = { party: "verbatim", note: "verbatim" } as const;
const SUBSCRIPTION_TEXT = { name: "verbatim", card_label: "verbatim", note: "verbatim" } as const;

export const financeCapabilityMetadata = {
  finance_list_books: READ,
  finance_get_overview: READ,
  finance_list_subscriptions: READ,
  finance_create_book: { ...WRITE, textPolicy: BOOK_TEXT },
  finance_update_book: { ...WRITE, textPolicy: BOOK_TEXT },
  finance_delete_book: DELETE,
  finance_create_account: { ...WRITE, textPolicy: ACCOUNT_TEXT },
  finance_update_account: { ...WRITE, textPolicy: ACCOUNT_TEXT },
  finance_delete_account: DELETE,
  finance_create_transaction: { ...WRITE, textPolicy: TRANSACTION_TEXT },
  finance_update_transaction: { ...WRITE, textPolicy: TRANSACTION_TEXT },
  finance_delete_transaction: DELETE,
  finance_create_subscription: { ...WRITE, textPolicy: SUBSCRIPTION_TEXT },
  finance_update_subscription: { ...WRITE, textPolicy: SUBSCRIPTION_TEXT },
  finance_delete_subscription: DELETE,
  finance_log_expense: { ...WRITE, textPolicy: TRANSACTION_TEXT },
  finance_log_income: { ...WRITE, textPolicy: TRANSACTION_TEXT },
  finance_mark_charge_paid: WRITE,
  finance_set_card_statement: WRITE,
} satisfies Record<keyof typeof financeCapabilitySchemas, AssistantCapabilityMetadata>;

export const FINANCE_DOMAIN_NOTE = `FINANCEIRO: organizado pelo mês, sem saldo. A pessoa vê quanto sai no mês, quanto já pagou e quanto falta; cobranças, cartões e gastos pertencem à conta dela, fora das fontes da rotina. Resolva UUIDs com as leituras financeiras; escritas exigem pedido explícito.
Dinheiro é centavos inteiros. Cada livro tem sua moeda; mudar a moeda não converte valores e não se somam moedas diferentes. O panorama exige book e month (YYYY-MM); responda totais pelo campo month dele, nunca somando uma página de movimentações.
Gasto: use finance_log_expense (sem cartão vai para Pix, débito ou dinheiro; com card_id entra na fatura; installments para parcelado). Entrada só se pedida: finance_log_income. Não crie conta corrente, saldo inicial nem transferência: a tela não mostra mais esses registros antigos.
Recorrente: finance_create_subscription com period weekly/monthly/annual, next_charge como data de referência (não avança ao pagar), ends_on para contrato ou parcelas com fim. account_id de um cartão = entra na fatura; de conta que não é cartão = débito automático; null = a pessoa marca como paga. Conta de uma vez só: period one_time com next_charge = vencimento.
Pagar: cobrança fora do cartão com finance_mark_charge_paid (amount_cents se o valor do mês veio diferente); fatura com finance_set_card_statement (valor informado e/ou paga). Não reescreva paid_charges nem statements inteiros.
O nome informado do gasto vai em party; category é uma chave fixa do schema (food para alimentação), nunca o nome do gasto. Exemplo: gasto de 25,90 com Almoço → amount_cents=2590, party="Almoço", category="food".
Arquivar cartão preserva compras e faturas. Apagar cartão apaga as compras lançadas nele; apagar livro remove tudo dele e o último livro é protegido. Apagar cobrança não cancela o serviço externo.
PATCH é plano com id: campos ausentes são preservados; null limpa apenas os anuláveis. Copie name, party e note da pessoa, sem inventar, expandir ou traduzir. Cartão só admite apelido/final de quatro dígitos, nunca número completo, CVV ou validade.`;

// tests/financeMonth.test.ts — o mês do Financeiro sem saldo: recorrentes, faturas e totais.
//
// Regras que a pessoa confere na hora: o que repete aparece todo mês (inclusive sem dia), cobrança
// no cartão entra na fatura em vez de ser paga uma a uma, pagar a fatura não diminui o valor dela,
// nenhuma compra cai numa fatura depois do vencimento e mês passado sem registro não vira dívida.

import { describe, expect, it } from "vitest";
import {
  cardStatement,
  chargeInMonth,
  closingDay,
  installmentAmounts,
  primeiraCobrancaMensal,
  installmentEnd,
  monthView,
  statementMonthFor,
  statementWindow,
  togglePaidCharge,
  withStatement,
} from "../shared/finance/month";
import { planExpense } from "../shared/finance/operations";
import type { Account, Subscription, Transaction } from "../shared/finance/contracts";

const cartao = (over: Partial<Account> = {}): Account => ({
  id: "card",
  book_id: "b1",
  kind: "card",
  name: "Cartão",
  institution: null,
  last4: null,
  opening_cents: 0,
  limit_cents: null,
  closing_day: null,
  due_day: 10,
  pay_from_id: null,
  color: null,
  archived: false,
  statements: [],
  balance_cents: null,
  invoice_cents: 0,
  ...over,
});

const conta = (over: Partial<Account> = {}): Account => ({
  ...cartao(),
  id: "cash",
  kind: "cash",
  due_day: null,
  balance_cents: 0,
  invoice_cents: null,
  ...over,
});

const fixo = (over: Partial<Subscription> = {}): Subscription => ({
  id: `s${Math.random()}`,
  name: "Fixo",
  amount_cents: 100_00,
  currency: "BRL",
  period: "monthly",
  next_charge: null,
  card_label: null,
  note: null,
  active: true,
  book_id: "b1",
  account_id: null,
  category: "subscriptions",
  charge_kind: "subscription",
  paid_charges: [],
  ends_on: null,
  created_at: "2026-09-01 12:00:00",
  ...over,
});

const gasto = (over: Partial<Transaction> = {}): Transaction => ({
  id: `t${Math.random()}`,
  book_id: "b1",
  kind: "expense",
  amount_cents: 0,
  occurred_on: "2026-10-05",
  account_id: "cash",
  dest_account_id: null,
  category: "food",
  party: null,
  note: null,
  repeat_period: null,
  repeat_next: null,
  subscription_id: null,
  ...over,
});

const ver = (over: Partial<Parameters<typeof monthView>[0]>) =>
  monthView({
    month: "2026-10",
    today: "2026-10-12",
    currency: "BRL",
    accounts: [],
    subscriptions: [],
    transactions: [],
    ...over,
  });

describe("Financeiro · recorrentes no mês", () => {
  it("mensal sem dia aparece em todo mês desde a criação, e não antes", () => {
    const s = fixo({ created_at: "2026-09-20 10:00:00" });
    expect(chargeInMonth(s, "2026-08")).toBeNull();
    expect(chargeInMonth(s, "2026-09")?.on).toBeNull();
    expect(chargeInMonth(s, "2026-12")?.count).toBe(1);
  });

  it("mensal com dia repete o dia e usa o último dia em mês curto", () => {
    const s = fixo({ next_charge: "2026-01-31", created_at: "2026-01-02 00:00:00" });
    expect(chargeInMonth(s, "2026-02")?.on).toBe("2026-02-28");
    expect(chargeInMonth(s, "2026-03")?.on).toBe("2026-03-31");
  });

  it("pagamento antigo que adiantou a data continua contando no mês pago", () => {
    // O fluxo anterior movia next_charge para o mês seguinte ao marcar como paga.
    const s = fixo({
      next_charge: "2026-11-10",
      paid_charges: [{ charge_on: "2026-10-10", paid_on: "2026-10-09", amount_cents: 100_00 }],
    });
    expect(ver({ subscriptions: [s] }).recurring[0]).toMatchObject({ on: "2026-10-10", status: "paid" });
    expect(ver({ month: "2026-11", subscriptions: [s] }).recurring[0]).toMatchObject({
      on: "2026-11-10",
      status: "pending",
    });
  });

  it("anual só cobra no mês do ano, mas aparece na lista como próxima", () => {
    const s = fixo({ period: "annual", next_charge: "2027-03-15", created_at: "2026-10-04 00:00:00" });
    expect(chargeInMonth(s, "2026-10")).toBeNull();
    expect(chargeInMonth(s, "2027-03")?.on).toBe("2027-03-15");
    const v = ver({ subscriptions: [s] });
    expect(v.recurring, "o anual entrava na conta sem aparecer").toHaveLength(0);
    expect(v.upcoming[0]).toMatchObject({ sub: s, next_month: "2027-03" });
  });

  it("semanal conta cada ocorrência do mês", () => {
    const diarista = fixo({ period: "weekly", amount_cents: 150_00, next_charge: "2026-10-02" });
    const v = ver({ subscriptions: [diarista] });
    expect(v.recurring[0]).toMatchObject({ count: 5, amount_cents: 750_00, on: "2026-10-16" });
    expect(chargeInMonth(diarista, "2026-11")?.dates).toEqual(["2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27"]);
  });

  it("data de fim encerra a recorrente e numera as parcelas", () => {
    const tv = fixo({
      name: "TV",
      amount_cents: 300_00,
      next_charge: "2026-09-20",
      ends_on: installmentEnd("2026-09-20", 3),
    });
    expect(tv.ends_on).toBe("2026-11-20");
    expect(ver({ subscriptions: [tv] }).recurring[0]!.installment).toEqual({ index: 2, total: 3 });
    expect(chargeInMonth(tv, "2026-12"), "parcela depois do fim").toBeNull();
  });

  // #68 (A3): recorrente nova com o dia já passado começa no próximo ciclo, sem nascer atrasada.
  it("recorrente nova com dia já passado começa no mês seguinte; a existente fica onde está", () => {
    expect(primeiraCobrancaMensal("2026-10", 5, "2026-10-12", true)).toBe("2026-11-05");
    expect(primeiraCobrancaMensal("2026-10", 20, "2026-10-12", true)).toBe("2026-10-20");
    expect(primeiraCobrancaMensal("2026-09", 20, "2026-10-12", true)).toBe("2026-10-20");
    expect(primeiraCobrancaMensal("2026-10", 5, "2026-10-12", false)).toBe("2026-10-05");
  });

  // #60 (B1): o valor digitado na compra parcelada é o total, não a parcela.
  it("parcelado divide o total e a última parcela leva os centavos que sobram", () => {
    expect(installmentAmounts(1_800_00, 6)).toEqual({ each: 300_00, last: 300_00 });
    expect(installmentAmounts(100_00, 3)).toEqual({ each: 33_33, last: 33_34 });

    const plano = planExpense({
      book_id: "b1",
      amount_cents: 1_800_00,
      occurred_on: "2026-09-20",
      card_id: "card",
      installments: 6,
      currency: "BRL",
      fallbackName: "Compra",
    });
    expect(plano).toMatchObject({
      kind: "installments",
      subscription: { amount_cents: 300_00, total_cents: 1_800_00, ends_on: "2027-02-20" },
    });

    const compra = fixo({
      amount_cents: 33_33,
      total_cents: 100_00,
      next_charge: "2026-09-20",
      ends_on: installmentEnd("2026-09-20", 3),
    });
    const parcelas = ["2026-09", "2026-10", "2026-11"].map(
      (month) => ver({ month, subscriptions: [compra] }).recurring[0]!.amount_cents,
    );
    expect(parcelas).toEqual([33_33, 33_33, 33_34]);
    expect(parcelas.reduce((a, b) => a + b, 0)).toBe(100_00);
  });

  it("outra moeda aparece na lista, fora das somas", () => {
    const usd = fixo({ name: "Serviço", currency: "USD", next_charge: "2026-10-05" });
    const v = ver({ subscriptions: [usd] });
    expect(v.recurring[0], "cobrança em outra moeda sumia da tela").toMatchObject({ foreign: true });
    expect(v.total_cents).toBe(0);
  });

  it("conta única fica fora dos recorrentes", () => {
    const boleto = fixo({ period: "one_time", charge_kind: "bill", next_charge: "2026-10-20" });
    const v = ver({ subscriptions: [boleto] });
    expect(v.recurring).toHaveLength(0);
    expect(v.oneOff).toHaveLength(1);
    expect(chargeInMonth(boleto, "2026-11")).toBeNull();
  });

  it("conta única antiga sem data fica no mês atual até ser paga", () => {
    const semData = fixo({ period: "one_time", charge_kind: "bill", next_charge: null });
    const agora = ver({ today: "2026-10-03", subscriptions: [semData] });
    expect(agora.oneOff[0]).toMatchObject({ on: null, status: "pending" });
    expect(agora.oneOff[0]!.sub, "a data provisória vazou para o registro").toBe(semData);
    expect(ver({ month: "2026-11", today: "2026-10-03", subscriptions: [semData] }).oneOff).toHaveLength(0);
  });

  it("marcar e desmarcar como paga mexe só no mês escolhido", () => {
    const s = fixo({ paid_charges: [{ charge_on: "2026-09-10", paid_on: "2026-09-10", amount_cents: 100_00 }] });
    const pago = togglePaidCharge(s, "2026-10", "2026-10-10", "2026-10-11", true);
    expect(pago.map((p) => p.charge_on)).toEqual(["2026-09-10", "2026-10-10"]);
    expect(
      togglePaidCharge({ ...s, paid_charges: pago }, "2026-10", null, "2026-10-11", false).map((p) => p.charge_on),
    ).toEqual(["2026-09-10"]);
  });

  it("conta variável usa o valor pago no mês", () => {
    const luz = fixo({ name: "Luz", amount_cents: 120_00, next_charge: "2026-10-15" });
    const paga = { ...luz, paid_charges: togglePaidCharge(luz, "2026-10", "2026-10-15", "2026-10-14", true, 180_00) };
    const v = ver({ subscriptions: [paga] });
    expect(v.total_cents, "o total ignorava o valor que veio na conta").toBe(180_00);
    expect(v.paid_cents).toBe(180_00);
    expect(ver({ month: "2026-11", subscriptions: [paga] }).recurring[0]!.amount_cents).toBe(120_00);
  });

  it("débito automático se paga sozinho na data", () => {
    const internet = fixo({ name: "Internet", amount_cents: 99_90, next_charge: "2026-10-08", account_id: "cash" });
    const outubro = ver({ accounts: [conta()], subscriptions: [internet] });
    expect(outubro.recurring[0]).toMatchObject({ autopay: true, status: "paid" });
    expect(outubro.due_cents).toBe(0);
    const antes = ver({ today: "2026-10-05", accounts: [conta()], subscriptions: [internet] });
    expect(antes.recurring[0]!.status).toBe("scheduled");
    expect(antes.due_cents).toBe(99_90);
  });

  it("mês passado sem registro fica neutro e não soma em falta pagar", () => {
    const aluguel = fixo({ amount_cents: 1500_00, next_charge: "2026-06-05", created_at: "2026-06-01 00:00:00" });
    const julho = ver({ month: "2026-07", subscriptions: [aluguel] });
    expect(julho.recurring[0]!.status, "o passado inteiro aparecia atrasado").toBe("unrecorded");
    expect(julho.due_cents).toBe(0);
    expect(julho.unrecorded_cents).toBe(1500_00);
  });
});

describe("Financeiro · fatura do cartão", () => {
  it("sem fechamento informado, estima uma semana antes do vencimento", () => {
    expect(closingDay({ closing_day: null, due_day: 10 })).toEqual({ day: 3, estimated: true });
    expect(closingDay({ closing_day: null, due_day: 5 })).toEqual({ day: 28, estimated: true });
    expect(statementWindow({ closing_day: null, due_day: 10 }, "2026-10")).toEqual({
      from: "2026-09-04",
      to: "2026-10-03",
    });
    expect(statementWindow({ closing_day: null, due_day: null }, "2026-10")).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });
  });

  it("compra depois do vencimento nunca entra na fatura já paga", () => {
    const paga = cartao({ statements: [{ month: "2026-10", amount_cents: null, paid_on: "2026-10-10" }] });
    const antes = ver({
      accounts: [paga],
      transactions: [gasto({ account_id: "card", amount_cents: 50_00, occurred_on: "2026-10-02" })],
    });
    const depois = ver({
      accounts: [paga],
      transactions: [
        gasto({ account_id: "card", amount_cents: 50_00, occurred_on: "2026-10-02" }),
        gasto({ account_id: "card", amount_cents: 300_00, occurred_on: "2026-10-25" }),
      ],
    });
    expect(depois.paid_cents, "o pago subia sem a pessoa pagar nada").toBe(antes.paid_cents);
    expect(statementMonthFor(paga, "2026-10-25")).toBe("2026-11");
  });

  it("recorrentes no cartão compõem a fatura e não têm pagamento próprio", () => {
    const gpt = fixo({ name: "gpt", amount_cents: 95_99, account_id: "card", next_charge: "2026-09-10" });
    const spotify = fixo({ name: "spotify", amount_cents: 12_90, account_id: "card" });
    const v = ver({ accounts: [cartao()], subscriptions: [gpt, spotify] });
    // Fecha dia 3: o gpt de 10/set caiu na fatura que vence 10/out; o de 10/out vai para novembro.
    expect(v.statements[0]!.amount_cents, "o cartão ignorava as cobranças ligadas a ele").toBe(108_89);
    expect(v.recurring.every((l) => l.status === "on_card")).toBe(true);
    expect(v.total_cents, "cobrança no cartão contada duas vezes").toBe(108_89);
  });

  it("pagar a fatura não diminui o valor; só marca como paga", () => {
    const gpt = fixo({ amount_cents: 95_99, account_id: "card" });
    const paga = cartao({ statements: withStatement(cartao(), "2026-10", { paid_on: "2026-10-09" }) });
    const v = ver({ accounts: [paga], subscriptions: [gpt] });
    expect(v.statements[0]).toMatchObject({ amount_cents: 95_99, paid_on: "2026-10-09" });
    expect(v.paid_cents).toBe(95_99);
    expect(v.due_cents).toBe(0);
  });

  it("valor informado prevalece sobre a soma lançada, e a diferença aparece nas categorias", () => {
    const card = cartao({ statements: [{ month: "2026-10", amount_cents: 1234_00, paid_on: null }] });
    const s = cardStatement(card, "2026-10", [fixo({ account_id: "card" })], [], "BRL");
    expect(s).toMatchObject({ computed_cents: 100_00, informed_cents: 1234_00, amount_cents: 1234_00 });
    const v = ver({ accounts: [card], subscriptions: [fixo({ account_id: "card" })] });
    expect(
      v.byCategory.reduce((sum, c) => sum + c.cents, 0),
      "o gráfico escondia o que não foi detalhado",
    ).toBe(1234_00);
  });

  it("limpar valor e pagamento remove a entrada do mês", () => {
    const card = cartao({ statements: [{ month: "2026-10", amount_cents: 50_00, paid_on: null }] });
    expect(withStatement(card, "2026-10", { amount_cents: null })).toEqual([]);
  });

  it("com fechamento informado, a fatura do mês junta compras do ciclo", () => {
    expect(statementWindow({ closing_day: 3, due_day: 10 }, "2026-10")).toEqual({
      from: "2026-09-04",
      to: "2026-10-03",
    });
    // Fecha dia 25 e vence dia 5: a fatura de outubro fechou em setembro.
    expect(statementWindow({ closing_day: 25, due_day: 5 }, "2026-10")).toEqual({
      from: "2026-08-26",
      to: "2026-09-25",
    });
  });

  it("limite usado inclui compras que já caíram na próxima fatura", () => {
    const card = cartao({
      limit_cents: 1000_00,
      statements: [{ month: "2026-10", amount_cents: 250_00, paid_on: null }],
    });
    const proxima = gasto({ account_id: "card", amount_cents: 100_00, occurred_on: "2026-10-06" });
    expect(cardStatement(card, "2026-10", [], [proxima], "BRL").limit_share).toBe(0.35);
    const paga = { ...card, statements: withStatement(card, "2026-10", { paid_on: "2026-10-10" }) };
    expect(cardStatement(paga, "2026-10", [], [proxima], "BRL").limit_share).toBe(0.1);
  });

  it("fatura de mês passado sem pagamento fica neutra", () => {
    const v = ver({
      month: "2026-08",
      accounts: [cartao({ statements: [{ month: "2026-08", amount_cents: 400_00, paid_on: null }] })],
    });
    expect(v.statements[0]!.unrecorded).toBe(true);
    expect(v.due_cents).toBe(0);
  });
});

describe("Financeiro · totais do mês", () => {
  it("soma fixos fora do cartão, faturas e gastos soltos", () => {
    const faculdade = fixo({
      amount_cents: 185_65,
      next_charge: "2026-10-10",
      paid_charges: [{ charge_on: "2026-10-10", paid_on: "2026-10-08", amount_cents: 185_65 }],
    });
    const academia = fixo({ amount_cents: 160_00, next_charge: "2026-10-20" });
    const gpt = fixo({ amount_cents: 95_99, account_id: "card" });
    const v = ver({
      accounts: [cartao(), conta()],
      subscriptions: [faculdade, academia, gpt],
      transactions: [gasto({ amount_cents: 30_00 }), gasto({ amount_cents: 99_00, occurred_on: "2026-09-30" })],
    });
    expect(v.total_cents).toBe(185_65 + 160_00 + 95_99 + 30_00);
    expect(v.paid_cents).toBe(185_65 + 30_00);
    expect(v.due_cents).toBe(160_00 + 95_99);
    expect(v.spending).toHaveLength(1);
  });

  it("lançamento ligado a uma cobrança é pagamento dela, não gasto a mais", () => {
    const luz = fixo({ amount_cents: 80_00, next_charge: "2026-10-15" });
    const v = ver({
      today: "2026-10-16",
      accounts: [conta()],
      subscriptions: [luz],
      transactions: [gasto({ amount_cents: 80_00, subscription_id: luz.id })],
    });
    expect(v.recurring[0]!.status).toBe("paid");
    expect(v.spending).toHaveLength(0);
    expect(v.total_cents).toBe(80_00);
  });

  it("entradas não entram no que sai, mas ficam somadas à parte", () => {
    const v = ver({
      accounts: [conta()],
      transactions: [gasto({ kind: "income", amount_cents: 3000_00 }), gasto({ amount_cents: 50_00 })],
    });
    expect(v.income_cents).toBe(3000_00);
    expect(v.total_cents).toBe(50_00);
  });

  it("custo mensal dos recorrentes divide o anual por 12 e ignora pausados e terminados", () => {
    const v = ver({
      subscriptions: [
        fixo({ amount_cents: 50_00 }),
        fixo({ period: "annual", amount_cents: 120_00 }),
        fixo({ active: false, amount_cents: 999_00 }),
        fixo({ amount_cents: 77_00, ends_on: "2026-08-10" }),
      ],
    });
    expect(v.recurring_monthly_cents).toBe(60_00);
  });
});

describe("Financeiro · semanal no mês atual", () => {
  it("só atrasa depois da última ocorrência e mostra a próxima data", () => {
    const diarista = fixo({ period: "weekly", amount_cents: 150_00, next_charge: "2026-10-01" });
    const linha = ver({ today: "2026-10-04", subscriptions: [diarista] }).recurring[0]!;
    expect(linha.status, "a primeira semana passada marcava o mês inteiro como atrasado").toBe("pending");
    expect(linha.on).toBe("2026-10-08");
    expect(ver({ today: "2026-10-30", subscriptions: [diarista] }).recurring[0]!.status).toBe("overdue");
  });
});

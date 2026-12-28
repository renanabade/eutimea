// tests/financeMes.test.ts — a matemática do MÊS, compartilhada e sem React.
//
// O saldo de uma conta é somado no SQL (tests/finance.test.ts prova aquilo, contra o banco). Aqui
// mora a outra metade: os quatro números do topo da tela e a barra de "onde o dinheiro foi", que
// saem das linhas do mês que a tela já recebeu.
//
// A REGRA QUE ESTE ARQUIVO EXISTE PRA SEGURAR: transferência não é gasto nem receita. A compra no
// crédito já contou como gasto no dia em que aconteceu — se pagar a fatura contar de novo, o mês
// mostra o dobro do que a pessoa gastou. É um erro que ninguém percebe olhando o código (as três
// somas parecem iguais) e que a pessoa percebe na hora, porque dinheiro é o número que ela
// confere. Por isso ele tem teste próprio em vez de confiar na leitura do diff.

import { describe, expect, it } from "vitest";
import { isoMais, mesMais, proximaOcorrencia, resumirMes } from "../shared/finance/calculations";
import type { Account, Subscription, Transaction } from "../shared/finance/contracts";

const conta = (over: Partial<Account> = {}): Account => ({
  id: "a1",
  book_id: "b1",
  kind: "checking",
  name: "Corrente",
  institution: null,
  last4: null,
  opening_cents: 0,
  limit_cents: null,
  closing_day: null,
  due_day: null,
  pay_from_id: null,
  color: null,
  archived: false,
  balance_cents: 0,
  invoice_cents: null,
  ...over,
});

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: `t${Math.random()}`,
  book_id: "b1",
  kind: "expense",
  amount_cents: 0,
  occurred_on: "2026-09-10",
  account_id: "a1",
  dest_account_id: null,
  category: "food",
  party: null,
  note: null,
  repeat_period: null,
  repeat_next: null,
  subscription_id: null,
  ...over,
});

const assinatura = (over: Partial<Subscription> = {}): Subscription => ({
  id: `s${Math.random()}`,
  name: "Streaming",
  amount_cents: 0,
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
  created_at: "2026-09-01",
  ...over,
});

const HOJE = "2026-09-10";

describe("Financeiro · o resumo do mês", () => {
  it("TRANSFERÊNCIA não entra em entrou nem em saiu", () => {
    const r = resumirMes(
      [
        tx({ kind: "income", amount_cents: 4200_00, category: "salary" }),
        tx({ kind: "expense", amount_cents: 180_00 }),
        // pagar a fatura do cartão: move dinheiro de lugar, não gasta de novo
        tx({ kind: "transfer", amount_cents: 1020_00, dest_account_id: "a2", category: null }),
      ],
      [conta({ balance_cents: 3000_00 })],
      [],
      HOJE,
    );
    expect(r.entrou, "transferência virou receita").toBe(4200_00);
    expect(r.gastou, "transferência virou gasto — o mês conta o mesmo dinheiro duas vezes").toBe(180_00);
    // e ela também não aparece em "onde o dinheiro foi"
    expect(r.porCategoria.map((f) => f.category)).toEqual(["food"]);
  });

  it("o disponível soma contas e IGNORA cartão e conta arquivada", () => {
    const r = resumirMes(
      [],
      [
        conta({ id: "a1", balance_cents: 2481_00 }),
        conta({ id: "a2", kind: "savings", balance_cents: 5819_00 }),
        // limite de crédito não é dinheiro que a pessoa tem
        conta({ id: "a3", kind: "card", balance_cents: null, invoice_cents: 1284_00, limit_cents: 6000_00 }),
        conta({ id: "a4", balance_cents: 900_00, archived: true }),
      ],
      [],
      HOJE,
    );
    expect(r.disponivel).toBe(2481_00 + 5819_00);
  });

  it("as próximas cobranças são 30 dias — nem o passado, nem o mês que vem inteiro", () => {
    const r = resumirMes(
      [
        // recorrente que volta dentro da janela
        tx({
          kind: "expense",
          amount_cents: 1400_00,
          repeat_period: "monthly",
          repeat_next: "2026-10-01",
          category: "home",
        }),
        // recorrente que só volta depois da janela
        tx({
          kind: "expense",
          amount_cents: 999_00,
          repeat_period: "annual",
          repeat_next: "2027-01-05",
          category: "other",
        }),
      ],
      [conta()],
      [
        assinatura({ amount_cents: 21_90, next_charge: "2026-09-15" }), // entra
        assinatura({ amount_cents: 14_90, next_charge: "2026-09-05" }), // já passou
        assinatura({ amount_cents: 99_00, next_charge: "2026-11-02" }), // longe demais
        assinatura({ amount_cents: 50_00, next_charge: "2026-09-16", active: false }), // cancelada
      ],
      HOJE,
    );
    expect(r.proximas).toBe(21_90 + 1400_00);
    expect(r.proximasPorMoeda).toEqual({ BRL: 21_90 + 1400_00 });
  });

  it("mantém próximas cobranças separadas quando as assinaturas têm moedas diferentes", () => {
    const r = resumirMes(
      [],
      [conta()],
      [
        assinatura({ amount_cents: 1000, currency: "BRL", next_charge: "2026-09-15" }),
        assinatura({ amount_cents: 2500, currency: "USD", next_charge: "2026-09-16" }),
      ],
      HOJE,
      "BRL",
    );
    expect(r.proximasPorMoeda).toEqual({ BRL: 1000, USD: 2500 });
    expect(r.proximas).toBe(1000);
  });

  it("separa cobrança, pagamento parcial e restante no mês selecionado", () => {
    const aluguel = assinatura({
      id: "aluguel",
      charge_kind: "bill",
      name: "Aluguel",
      amount_cents: 300_00,
      next_charge: "2026-09-20",
    });
    const r = resumirMes(
      [
        tx({ amount_cents: 100_00, subscription_id: aluguel.id, occurred_on: "2026-09-12", category: "home" }),
        tx({ amount_cents: 90_00, occurred_on: "2026-09-12" }),
      ],
      [conta()],
      [aluguel],
      HOJE,
      "BRL",
      "2026-09",
    );
    expect(r.cobrado).toBe(300_00);
    expect(r.pago).toBe(100_00);
    expect(r.restante).toBe(200_00);
    expect(r.gastou).toBe(190_00);
  });

  it("confirma cobrança sem conta nem gasto e preserva o histórico após avançar o vencimento", () => {
    const assinaturaPaga = assinatura({
      amount_cents: 300_00,
      next_charge: "2026-10-20",
      paid_charges: [{ charge_on: "2026-09-20", paid_on: "2026-09-18", amount_cents: 300_00 }],
    });
    const setembro = resumirMes([], [], [assinaturaPaga], HOJE, "BRL", "2026-09");
    const outubro = resumirMes([], [], [assinaturaPaga], HOJE, "BRL", "2026-10");
    expect(setembro).toMatchObject({ cobrado: 300_00, pago: 300_00, restante: 0, gastou: 0 });
    expect(outubro).toMatchObject({ cobrado: 300_00, pago: 0, restante: 300_00, gastou: 0 });
  });

  it("desconta confirmação parcial sem criar movimentação", () => {
    const r = resumirMes(
      [],
      [],
      [
        assinatura({
          amount_cents: 300_00,
          next_charge: "2026-09-20",
          paid_charges: [{ charge_on: "2026-09-20", paid_on: "2026-09-18", amount_cents: 100_00 }],
        }),
      ],
      HOJE,
      "BRL",
      "2026-09",
    );
    expect(r).toMatchObject({ cobrado: 300_00, pago: 100_00, restante: 200_00, gastou: 0 });
  });

  it("aceita a assinatura do cache anterior à coluna de pagamentos", () => {
    const legado = {
      ...assinatura({ amount_cents: 90_00, next_charge: "2026-09-20" }),
      paid_charges: undefined,
    } as unknown as Subscription;
    expect(resumirMes([], [], [legado], HOJE, "BRL", "2026-09")).toMatchObject({
      cobrado: 90_00,
      pago: 0,
      restante: 90_00,
    });
  });

  it("usa o mês selecionado em vez de uma janela móvel de trinta dias", () => {
    const setembro = resumirMes(
      [],
      [conta()],
      [
        assinatura({ amount_cents: 100_00, next_charge: "2026-09-30" }),
        assinatura({ amount_cents: 200_00, next_charge: "2026-10-01" }),
      ],
      HOJE,
      "BRL",
      "2026-09",
    );
    expect(setembro.cobrado).toBe(100_00);
    expect(setembro.restante).toBe(100_00);
  });

  it("a barra compara categorias entre si, e a maior é a régua — não há meta", () => {
    const r = resumirMes(
      [
        tx({ amount_cents: 1400_00, category: "home" }),
        tx({ amount_cents: 700_00, category: "food" }),
        tx({ amount_cents: 80_00, category: "food" }),
        tx({ amount_cents: 100_00, category: null }),
      ],
      [conta()],
      [],
      HOJE,
    );
    expect(r.porCategoria.map((f) => [f.category, f.cents])).toEqual([
      ["home", 1400_00],
      ["food", 780_00],
      ["uncategorized", 100_00],
    ]);
    expect(r.porCategoria[0]!.share).toBe(1);
    expect(r.porCategoria[1]!.share).toBeCloseTo(780 / 1400, 5);
  });
});

describe("Financeiro · datas sem fuso", () => {
  it("somar dias não escorrega de dia", () => {
    expect(isoMais("2026-09-10", 30)).toBe("2026-10-10");
    expect(isoMais("2026-12-31", 1)).toBe("2027-01-01");
    // ano bissexto: 2028 tem 29 de fevereiro
    expect(isoMais("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("andar de mês vira o ano nos dois sentidos", () => {
    expect(mesMais("2026-12", 1)).toBe("2027-01");
    expect(mesMais("2026-01", -1)).toBe("2025-12");
    expect(mesMais("2026-09", 12)).toBe("2027-09");
  });

  it("a recorrência do dia 31 cai no último dia do mês curto, e não vaza pro seguinte", () => {
    // Um aluguel do dia 31 em janeiro não pode virar 3 de março: a data que a tela mostraria
    // estaria num mês que a pessoa não escolheu.
    expect(proximaOcorrencia("2026-01-31", "monthly")).toBe("2026-02-28");
    expect(proximaOcorrencia("2026-03-31", "monthly")).toBe("2026-04-30");
    expect(proximaOcorrencia("2026-09-03", "monthly")).toBe("2026-10-03");
    expect(proximaOcorrencia("2026-09-03", "annual")).toBe("2027-09-03");
    expect(proximaOcorrencia("2026-09-03", "weekly")).toBe("2026-09-10");
  });
});

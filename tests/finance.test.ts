// tests/finance.test.ts: FINANCE V1: recurring subscriptions.
//
// What this file guarantees, beyond CRUD:
//
// • access is by FEATURE, not by the plan key: without a plan, the free preview of the current month (#90 A7);
//   outside it, the limit (the Assistant and another book remain plan-only);
// • LOSING THE PLAN DELETES NOTHING. It is the easiest promise to break by accident, because the lazy path would be
//   to clear the table on cancellation. Reactivating brings everything back intact;
// • the three texts (name, card nickname, note) are user content and are born encrypted: the dump must not contain
//   the service name in plaintext (docs/ENCRYPTION.md);
// • per-account scope (CONTRACTS §9);
// • money is an INTEGER in cents. Floating point sums wrong, and a sum of money is precisely the number the person
//   checks.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { localDay } from "../shared/statistics";
import { shiftMonth } from "../shared/finance/month";

/** Current month in the account's time zone, the same the server uses for the preview. */
async function mesDaConta(userId: string): Promise<string> {
  const row = await h.db
    .prepare("SELECT time_zone FROM users WHERE id=?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  return localDay(new Date().toISOString(), row?.time_zone || "UTC").slice(0, 7);
}

let h: Harness;
const KEK = randomBytes(32).toString("base64");
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h.dispose();
});

async function comPlano(nome: string) {
  const u = await h.createUser(nome);
  await h.db
    .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, ?3, 'test')")
    .bind(randomUUID(), u.id, PLAN_KEY)
    .run();
  return u;
}
const tirarPlano = (userId: string) => h.db.prepare("DELETE FROM entitlements WHERE user_id = ?1").bind(userId).run();

const NOVA = {
  name: "ChatGPT Plus",
  amount_cents: 10990,
  currency: "BRL",
  period: "monthly",
  next_charge: "2026-09-04",
  card_label: "Visa pessoal",
  note: "renova sozinho",
};

describe("Finance · CRUD", () => {
  it("creates, reads, edits and deletes a subscription", async () => {
    const u = await comPlano("Assinante");

    const criada = await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA);
    expect(criada.status).toBe(201);
    expect(criada.json.subscription).toMatchObject({
      name: "ChatGPT Plus",
      amount_cents: 10990,
      currency: "BRL",
      period: "monthly",
      next_charge: "2026-09-04",
      card_label: "Visa pessoal",
      active: true,
    });
    const id = criada.json.subscription.id as string;

    const lista = await h.request(u.token, "GET", "/api/finance/subscriptions");
    expect(lista.status).toBe(200);
    expect(lista.json.subscriptions).toHaveLength(1);
    expect(lista.json.subscriptions[0].note).toBe("renova sozinho");

    const editada = await h.request(u.token, "PATCH", `/api/finance/subscriptions/${id}`, { amount_cents: 11990 });
    expect(editada.status).toBe(200);
    expect(editada.json.subscription.amount_cents).toBe(11990);
    expect(editada.json.subscription.name, "editar o valor não pode perder o texto").toBe("ChatGPT Plus");
    expect(editada.json.subscription.card_label).toBe("Visa pessoal");

    const cancelada = await h.request(u.token, "PATCH", `/api/finance/subscriptions/${id}`, { active: false });
    expect(cancelada.json.subscription.active).toBe(false);

    expect((await h.request(u.token, "DELETE", `/api/finance/subscriptions/${id}`)).status).toBe(200);
    expect((await h.request(u.token, "GET", "/api/finance/subscriptions")).json.subscriptions).toHaveLength(0);
  });

  it("a subscription without a charge date is a REAL case, not an error", async () => {
    const u = await comPlano("SemData");
    const r = await h.request(u.token, "POST", "/api/finance/subscriptions", {
      name: "Serviço",
      amount_cents: 990,
      currency: "BRL",
      period: "annual",
      next_charge: null,
    });
    expect(r.status).toBe(201);
    expect(r.json.subscription.next_charge).toBeNull();
  });

  it("the list puts whoever charges first at the top, and undated ones at the end", async () => {
    const u = await comPlano("Ordem");
    for (const [nome, data] of [
      ["C", null],
      ["B", "2026-10-20"],
      ["A", "2026-09-05"],
    ] as const) {
      await h.request(u.token, "POST", "/api/finance/subscriptions", {
        name: nome,
        amount_cents: 100,
        currency: "BRL",
        period: "monthly",
        next_charge: data,
      });
    }
    const nomes = (await h.request(u.token, "GET", "/api/finance/subscriptions")).json.subscriptions.map(
      (s: { name: string }) => s.name,
    );
    expect(nomes).toEqual(["A", "B", "C"]);
  });

  it("the amount is an integer in cents, no floats", async () => {
    const u = await comPlano("Centavos");
    const quebrado = await h.request(u.token, "POST", "/api/finance/subscriptions", { ...NOVA, amount_cents: 109.9 });
    expect(quebrado.status).toBe(400);
  });
});

describe("Finance · access is by feature, and the data survives it", () => {
  it("without a plan, the free preview: recurring charges work; the extra book is the limit", async () => {
    const u = await h.createUser("Grátis");
    expect((await h.request(u.token, "GET", "/api/finance/subscriptions")).status).toBe(200);
    expect((await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA)).status).toBe(201);
    const livro = await h.request(u.token, "POST", "/api/finance/books", { name: "Viagem", currency: "BRL" });
    expect(livro.status).toBe(422);
    expect(livro.json).toMatchObject({ error: "preview_limit", feature: "finance", limit: "finance_books" });
  });

  it("LOSING THE PLAN DELETES NOTHING, and reactivating brings everything back", async () => {
    const u = await comPlano("Cancelada");
    await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA);
    await h.request(u.token, "POST", "/api/finance/subscriptions", {
      name: "Domínio",
      amount_cents: 18000,
      currency: "BRL",
      period: "annual",
    });

    await tirarPlano(u.id);
    expect((await h.request(u.token, "GET", "/api/finance/subscriptions")).status).toBe(200);

    // the rows are still there: the gate is about ACCESS, not destruction
    const guardadas = await h.db
      .prepare("SELECT COUNT(*) AS n FROM finance_subscriptions WHERE user_id = ?1")
      .bind(u.id)
      .first<{ n: number }>();
    expect(guardadas!.n, "cancelar plano não pode apagar dado do usuário").toBe(2);

    // reativa
    await h.db
      .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, ?3, 'test')")
      .bind(randomUUID(), u.id, PLAN_KEY)
      .run();
    const volta = await h.request(u.token, "GET", "/api/finance/subscriptions");
    expect(volta.status).toBe(200);
    expect(volta.json.subscriptions).toHaveLength(2);
    expect(volta.json.subscriptions.map((s: { name: string }) => s.name).sort()).toEqual(["ChatGPT Plus", "Domínio"]);
  });

  it("§9 · one account's subscription does not show up or change through another", async () => {
    const dona = await comPlano("Dona");
    const outra = await comPlano("Outra");
    const id = (await h.request(dona.token, "POST", "/api/finance/subscriptions", NOVA)).json.subscription.id;

    expect((await h.request(outra.token, "GET", "/api/finance/subscriptions")).json.subscriptions).toHaveLength(0);
    expect(
      (await h.request(outra.token, "PATCH", `/api/finance/subscriptions/${id}`, { name: "roubado" })).status,
    ).toBe(404);
    expect((await h.request(outra.token, "DELETE", `/api/finance/subscriptions/${id}`)).status).toBe(404);
    expect((await h.request(dona.token, "GET", "/api/finance/subscriptions")).json.subscriptions[0].name).toBe(
      "ChatGPT Plus",
    );
  });
});

describe("Finance · encryption at rest (docs/ENCRYPTION.md)", () => {
  it("name, card nickname and note do NOT stay in plaintext in the database", async () => {
    const u = await comPlano("Cifrada");
    const marca = `SEGREDO-${randomUUID()}`;
    await h.request(u.token, "POST", "/api/finance/subscriptions", {
      ...NOVA,
      name: `${marca}-nome`,
      card_label: `${marca}-cartao`,
      note: `${marca}-nota`,
    });

    const linha = await h.db
      .prepare("SELECT * FROM finance_subscriptions WHERE user_id = ?1")
      .bind(u.id)
      .first<Record<string, unknown>>();
    expect(linha!.enc, "a linha deveria estar cifrada com a KEK presente").toBe(1);
    for (const col of ["name", "card_label", "note"]) {
      expect(String(linha![col] ?? ""), `${col} vazou em claro`).not.toContain(marca);
    }
    for (const col of ["name_enc", "card_label_enc", "note_enc"]) {
      expect(String(linha![col] ?? ""), `${col} deveria ter ciphertext`).toBeTruthy();
      expect(String(linha![col]), `${col} vazou em claro`).not.toContain(marca);
    }

    // and comes back whole through the route
    const lida = (await h.request(u.token, "GET", "/api/finance/subscriptions")).json.subscriptions[0];
    expect(lida.name).toBe(`${marca}-nome`);
    expect(lida.card_label).toBe(`${marca}-cartao`);
    expect(lida.note).toBe(`${marca}-nota`);
  });

  it("editing only the name does not corrupt the other two encrypted fields", async () => {
    // the trap: writing a new field and leaving `enc` lying about its neighbors
    const u = await comPlano("Reedita");
    const id = (await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA)).json.subscription.id;
    const r = await h.request(u.token, "PATCH", `/api/finance/subscriptions/${id}`, { name: "Claude" });
    expect(r.status).toBe(200);
    expect(r.json.subscription.name).toBe("Claude");
    expect(r.json.subscription.card_label).toBe("Visa pessoal");
    expect(r.json.subscription.note).toBe("renova sozinho");
  });
});

describe("Finance · authentication before authorization", () => {
  // When mounting the route, requireAuth was forgotten and EVERY call became a 500: the bind blew up with `userId`
  // undefined. The symptom hid the cause: the plan gate seemed to be working (nothing got through), but the
  // authentication door did not exist. They are two layers, in this order, and the feature one can never be the
  // only one.
  it("the /finance group has requireAuth, and it comes BEFORE route", () => {
    const index = readFileSync("worker/index.ts", "utf8");
    const usa = index.indexOf('api.use("/finance/*", requireAuth);');
    const monta = index.indexOf('api.route("/finance", financeRoutes);');
    expect(usa, "/finance sem requireAuth").toBeGreaterThan(-1);
    expect(monta).toBeGreaterThan(-1);
    expect(usa, "requireAuth precisa ser registrado antes do route").toBeLessThan(monta);
  });
});

// ── V3 · the book, accounts and transactions ──
//
// What this block guarantees, and why each thing matters:
//
// • A TRANSFER IS NOT SPENDING. Paying the card statement moves money from one place to another; the spending was
//   the purchase, on the day it happened. If someone ever "simplifies" the transfer into a pair of rows (out here,
//   in there), the month starts counting the same money twice, silently, in a number the person checks.
// • THE BALANCE IS DERIVED, never a field someone updates. A stored balance is a balance that drifts.
// • Per-account scope (CONTRACTS §9) on the three new tables.
// • Encryption at rest on all three (docs/ENCRYPTION.md) and readable export (LGPD).
// • The book is a CLOSED universe: an account of one book does not enter a transaction of another.

const LIVRO_PADRAO = undefined as unknown as string; // "no book" = the default one, created on demand

async function abrirFinanceiro(u: TestUser, mes = "2026-09") {
  return h.request(u.token, "GET", `/api/finance/overview?month=${mes}`);
}

async function criarConta(u: TestUser, bookId: string, corpo: Record<string, unknown>) {
  const r = await h.request(u.token, "POST", "/api/finance/accounts", { book_id: bookId, ...corpo });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json.account as Record<string, any>;
}

async function lancar(u: TestUser, bookId: string, corpo: Record<string, unknown>) {
  return h.request(u.token, "POST", "/api/finance/transactions", { book_id: bookId, ...corpo });
}

describe("Finance V3 · the default book is born on its own and adopts the past", () => {
  it("the first read creates the book, and the 0050 subscription goes into it", async () => {
    const u = await comPlano("Dono do livro");

    // a subscription created BEFORE any book existed (the case of whoever already used V1)
    const antes = await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA);
    expect(antes.status).toBe(201);
    await h.db.prepare("UPDATE finance_subscriptions SET book_id = NULL WHERE user_id = ?1").bind(u.id).run();

    const ov = await abrirFinanceiro(u);
    expect(ov.status).toBe(200);
    expect(ov.json.book.is_default).toBe(true);
    // the name is EMPTY on purpose: the screen is what calls it "Personal", in the reader's language
    expect(ov.json.book.name).toBe("");
    expect(ov.json.subscriptions).toHaveLength(1);

    const adotada = await h.db
      .prepare("SELECT book_id FROM finance_subscriptions WHERE user_id = ?1")
      .bind(u.id)
      .first<{ book_id: string | null }>();
    expect(adotada?.book_id, "a assinatura de 0050 ficou órfã").toBe(ov.json.book.id);
  });

  it("the LAST book is not deleted: an account with no book at all is not a state, it is a screen that disappears", async () => {
    const u = await comPlano("Dono do único livro");
    const ov = await abrirFinanceiro(u);
    const apagar = await h.request(u.token, "DELETE", `/api/finance/books/${ov.json.book.id}`);
    expect(apagar.status).toBe(422);
    expect(apagar.json.error).toBe("last_book");
  });

  it("the CURRENCY belongs to the book, and changing it neither converts nor touches a stored amount", async () => {
    const u = await comPlano("Viajante");
    const ov = await abrirFinanceiro(u);
    const conta = await criarConta(u, ov.json.book.id, { kind: "checking", name: "Corrente", opening_cents: 100_00 });
    await lancar(u, ov.json.book.id, {
      kind: "expense",
      amount_cents: 25_00,
      occurred_on: "2026-09-02",
      account_id: conta.id,
      category: "food",
    });

    const trocou = await h.request(u.token, "PATCH", `/api/finance/books/${ov.json.book.id}`, { currency: "EUR" });
    expect(trocou.status).toBe(200);
    expect(trocou.json.book.currency).toBe("EUR");

    const depois = await abrirFinanceiro(u);
    expect(depois.json.book.currency).toBe("EUR");
    // the number is the SAME: changing currency is a mask. Converting without a rate would be inventing a value.
    expect(depois.json.transactions[0].amount_cents).toBe(25_00);
    expect(depois.json.accounts[0].balance_cents).toBe(75_00);
  });
});

describe("Finance V3 · the math of money", () => {
  it("the balance is DERIVED: opening + income − expenses − sent + received", async () => {
    const u = await comPlano("Contador");
    const ov = await abrirFinanceiro(u);
    const livro = ov.json.book.id as string;

    const corrente = await criarConta(u, livro, { kind: "checking", name: "Corrente", opening_cents: 1000_00 });
    const poupanca = await criarConta(u, livro, { kind: "savings", name: "Poupança", opening_cents: 0 });

    await lancar(u, livro, {
      kind: "income",
      amount_cents: 4200_00,
      occurred_on: "2026-09-01",
      account_id: corrente.id,
      category: "salary",
    });
    await lancar(u, livro, {
      kind: "expense",
      amount_cents: 180_00,
      occurred_on: "2026-09-02",
      account_id: corrente.id,
      category: "food",
    });
    await lancar(u, livro, {
      kind: "transfer",
      amount_cents: 500_00,
      occurred_on: "2026-09-03",
      account_id: corrente.id,
      dest_account_id: poupanca.id,
    });

    const depois = await abrirFinanceiro(u);
    const saldo = (id: string) => (depois.json.accounts as any[]).find((a) => a.id === id).balance_cents;
    expect(saldo(corrente.id)).toBe(1000_00 + 4200_00 - 180_00 - 500_00);
    expect(saldo(poupanca.id)).toBe(500_00);

    // and no column stores the balance: a stored balance drifts from the history
    const colunas = await h.db.prepare("PRAGMA table_info(finance_accounts)").all<{ name: string }>();
    const nomes = colunas.results.map((c) => c.name);
    expect(nomes).toContain("opening_cents");
    expect(nomes, "nasceu uma coluna de saldo — ela vai divergir do histórico").not.toContain("balance_cents");
  });

  it("PAYING THE STATEMENT lowers the card without counting the spending again", async () => {
    // The error this test exists to prevent: the credit purchase already counted as spending on the day it
    // happened. If paying the statement also counts, the whole month shows double the spending, and the person only
    // finds out by checking by hand, which is precisely what they came here to avoid.
    const u = await comPlano("Dono do cartão");
    const ov = await abrirFinanceiro(u);
    const livro = ov.json.book.id as string;

    const corrente = await criarConta(u, livro, { kind: "checking", name: "Corrente", opening_cents: 2000_00 });
    const cartao = await criarConta(u, livro, {
      kind: "card",
      name: "Ultravioleta",
      last4: "4421",
      limit_cents: 6000_00,
      closing_day: 12,
      due_day: 19,
    });

    await lancar(u, livro, {
      kind: "expense",
      amount_cents: 184_90,
      occurred_on: "2026-09-03",
      account_id: cartao.id,
      category: "food",
    });
    await lancar(u, livro, {
      kind: "expense",
      amount_cents: 109_90,
      occurred_on: "2026-09-03",
      account_id: cartao.id,
      category: "subscriptions",
    });

    const comFatura = await abrirFinanceiro(u);
    const cartaoAgora = (comFatura.json.accounts as any[]).find((a) => a.id === cartao.id);
    expect(cartaoAgora.invoice_cents).toBe(184_90 + 109_90);
    // credit limit is NOT money: the card does not enter the available balance
    expect(cartaoAgora.balance_cents).toBeNull();

    // pays the statement: a transfer from checking TO the card
    await lancar(u, livro, {
      kind: "transfer",
      amount_cents: 294_80,
      occurred_on: "2026-09-19",
      account_id: corrente.id,
      dest_account_id: cartao.id,
    });

    const pago = await abrirFinanceiro(u);
    const contas = pago.json.accounts as any[];
    expect(contas.find((a) => a.id === cartao.id).invoice_cents, "a fatura não zerou ao ser paga").toBe(0);
    expect(contas.find((a) => a.id === corrente.id).balance_cents).toBe(2000_00 - 294_80);

    // and the month's SPENDING remains only the two purchases: the payment is not new spending
    const gastos = (pago.json.transactions as any[]).filter((t) => t.kind === "expense");
    expect(gastos.reduce((n, t) => n + t.amount_cents, 0)).toBe(184_90 + 109_90);
  });

  it("a transfer gets no category, and cannot go to the same account or to another book", async () => {
    const u = await comPlano("Transferidor");
    const ov = await abrirFinanceiro(u);
    const livro = ov.json.book.id as string;
    const a = await criarConta(u, livro, { kind: "checking", name: "A" });
    const b = await criarConta(u, livro, { kind: "savings", name: "B" });

    // a category sent on a transfer is DISCARDED: a transfer is not spending, so it has no "where the money went";
    // letting it in would pollute the spending bar with money that did not leave anywhere.
    const ok = await lancar(u, livro, {
      kind: "transfer",
      amount_cents: 10_00,
      occurred_on: "2026-09-04",
      account_id: a.id,
      dest_account_id: b.id,
      category: "food",
    });
    expect(ok.status).toBe(201);
    expect(ok.json.transaction.category).toBeNull();

    const mesma = await lancar(u, livro, {
      kind: "transfer",
      amount_cents: 10_00,
      occurred_on: "2026-09-04",
      account_id: a.id,
      dest_account_id: a.id,
    });
    expect(mesma.status, "transferência de X pra X foi aceita").toBe(422);

    const semDestino = await lancar(u, livro, {
      kind: "transfer",
      amount_cents: 10_00,
      occurred_on: "2026-09-04",
      account_id: a.id,
    });
    expect(semDestino.status).toBe(422);

    // another book: the universe is closed
    const outro = await h.request(u.token, "POST", "/api/finance/books", { name: "Empresa", currency: "BRL" });
    expect(outro.status).toBe(201);
    const cruzada = await lancar(u, outro.json.book.id, {
      kind: "expense",
      amount_cents: 10_00,
      occurred_on: "2026-09-04",
      account_id: a.id,
      category: "food",
    });
    expect(cruzada.status, "a conta de um livro entrou na movimentação de outro").toBe(422);
    expect(cruzada.json.error).toBe("account_not_found");
  });

  it("deleting the account takes its transactions with it and releases whatever pointed to it", async () => {
    const u = await comPlano("Faxineiro");
    const ov = await abrirFinanceiro(u);
    const livro = ov.json.book.id as string;
    const corrente = await criarConta(u, livro, { kind: "checking", name: "Corrente" });
    const cartao = await criarConta(u, livro, { kind: "card", name: "Cartão", pay_from_id: corrente.id });
    await lancar(u, livro, {
      kind: "expense",
      amount_cents: 50_00,
      occurred_on: "2026-09-05",
      account_id: corrente.id,
      category: "food",
    });

    const apagou = await h.request(u.token, "DELETE", `/api/finance/accounts/${corrente.id}`);
    expect(apagou.status).toBe(200);

    const sobrou = await h.db
      .prepare("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_id = ?1 AND account_id = ?2")
      .bind(u.id, corrente.id)
      .first<{ n: number }>();
    expect(sobrou?.n, "movimentação órfã apontando pra conta apagada").toBe(0);

    const cartaoDepois = await h.db
      .prepare("SELECT pay_from_id FROM finance_accounts WHERE id = ?1")
      .bind(cartao.id)
      .first<{ pay_from_id: string | null }>();
    expect(cartaoDepois?.pay_from_id, "o cartão ficou apontando pra uma conta que não existe").toBeNull();
  });
});

describe("Finance V3 · per-account scope (CONTRACTS §9)", () => {
  it("neither the neighbor's book, account nor transaction shows up or changes", async () => {
    const dono = await comPlano("Dono V3");
    const vizinho = await comPlano("Vizinho V3");

    const meu = await abrirFinanceiro(dono);
    const livro = meu.json.book.id as string;
    const conta = await criarConta(dono, livro, { kind: "checking", name: "Só minha" });
    const tx = await lancar(dono, livro, {
      kind: "expense",
      amount_cents: 30_00,
      occurred_on: "2026-09-06",
      account_id: conta.id,
      category: "food",
    });
    expect(tx.status).toBe(201);

    // the neighbor does not read my book even by id
    const espiar = await h.request(vizinho.token, "GET", `/api/finance/overview?book=${livro}&month=2026-09`);
    expect(espiar.status).toBe(404);

    // nor changes or deletes what is mine
    expect(
      (await h.request(vizinho.token, "PATCH", `/api/finance/accounts/${conta.id}`, { name: "roubada" })).status,
    ).toBe(404);
    expect((await h.request(vizinho.token, "DELETE", `/api/finance/accounts/${conta.id}`)).status).toBe(404);
    expect(
      (
        await h.request(vizinho.token, "PATCH", `/api/finance/transactions/${tx.json.transaction.id}`, {
          amount_cents: 1,
        })
      ).status,
    ).toBe(404);
    expect((await h.request(vizinho.token, "DELETE", `/api/finance/books/${livro}`)).status).toBe(404);

    const intacta = await abrirFinanceiro(dono);
    expect(intacta.json.accounts[0].name).toBe("Só minha");
    expect(intacta.json.transactions[0].amount_cents).toBe(30_00);
  });

  it("without a plan, only the current month: another month is the limit on the server, and the data survives", async () => {
    const u = await comPlano("Assinante V3");
    const ov = await abrirFinanceiro(u);
    const livro = ov.json.book.id as string;
    const conta = await criarConta(u, livro, { kind: "checking", name: "Fica" });
    const antigo = await lancar(u, livro, {
      kind: "expense",
      amount_cents: 12_00,
      occurred_on: "2026-09-07",
      account_id: conta.id,
      category: "food",
    });
    const mes = await mesDaConta(u.id);

    await tirarPlano(u.id);
    const limite = { error: "preview_limit", feature: "finance", limit: "finance_month", month: mes };
    // Reading: the overview without a month is the current month's; another month is the limit.
    const corrente = await h.request(u.token, "GET", "/api/finance/overview");
    expect(corrente.status).toBe(200);
    expect(corrente.json).toMatchObject({ month: mes, transactions: [] });
    expect((await abrirFinanceiro(u)).json).toMatchObject(limite);
    expect((await h.request(u.token, "GET", "/api/finance/books")).status).toBe(200);
    // Writing: in the current month it works; outside it (creating, moving, editing or deleting the old one) it
    // does not.
    const novo = await lancar(u, livro, {
      kind: "expense",
      amount_cents: 5_00,
      occurred_on: `${mes}-01`,
      account_id: conta.id,
    });
    expect(novo.status).toBe(201);
    const novoId = novo.json.transaction.id as string;
    expect(
      (
        await lancar(u, livro, {
          kind: "expense",
          amount_cents: 1,
          occurred_on: `${shiftMonth(mes, -1)}-01`,
          account_id: conta.id,
        })
      ).json,
    ).toMatchObject(limite);
    expect(
      (
        await h.request(u.token, "PATCH", `/api/finance/transactions/${novoId}`, {
          occurred_on: `${shiftMonth(mes, 1)}-01`,
        })
      ).status,
    ).toBe(422);
    expect(
      (await h.request(u.token, "PATCH", `/api/finance/transactions/${novoId}`, { amount_cents: 6_00 })).status,
    ).toBe(200);
    expect(
      (
        await h.request(u.token, "PATCH", `/api/finance/transactions/${antigo.json.transaction.id}`, {
          amount_cents: 1,
        })
      ).status,
    ).toBe(422);
    expect((await h.request(u.token, "DELETE", `/api/finance/transactions/${antigo.json.transaction.id}`)).status).toBe(
      422,
    );
    expect(
      (await h.request(u.token, "POST", "/api/finance/accounts", { book_id: livro, kind: "cash", name: "x" })).status,
    ).toBe(201);

    // LOSING THE PLAN DELETES NOTHING
    await h.db
      .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, ?3, 'test')")
      .bind(randomUUID(), u.id, PLAN_KEY)
      .run();
    const voltou = await abrirFinanceiro(u);
    expect(voltou.json.accounts).toHaveLength(2);
    expect(voltou.json.transactions).toHaveLength(1);
    expect(voltou.json.transactions[0].amount_cents).toBe(12_00);
  });
});

describe("Finance V3 · encryption at rest and export (docs/ENCRYPTION.md, LGPD)", () => {
  it("book name, account name/institution and transaction counterparty/note do not stay in plaintext", async () => {
    const u = await comPlano("Dono cifrado");
    const marca = randomUUID().slice(0, 8);

    const criado = await h.request(u.token, "POST", "/api/finance/books", { name: `Livro-${marca}`, currency: "BRL" });
    expect(criado.status).toBe(201);
    const livro = criado.json.book.id as string;
    const conta = await criarConta(u, livro, {
      kind: "checking",
      name: `Conta-${marca}`,
      institution: `Banco-${marca}`,
    });
    const tx = await lancar(u, livro, {
      kind: "expense",
      amount_cents: 42_00,
      occurred_on: "2026-09-08",
      account_id: conta.id,
      category: "food",
      party: `Onde-${marca}`,
      note: `Nota-${marca}`,
    });
    expect(tx.status).toBe(201);

    const bruto = async (sql: string) => JSON.stringify((await h.db.prepare(sql).bind(u.id).all()).results);
    const dumpLivro = await bruto("SELECT * FROM finance_books WHERE user_id = ?1");
    const dumpConta = await bruto("SELECT * FROM finance_accounts WHERE user_id = ?1");
    const dumpTx = await bruto("SELECT * FROM finance_transactions WHERE user_id = ?1");

    for (const [onde, dump] of [
      ["livro", dumpLivro],
      ["conta", dumpConta],
      ["movimentação", dumpTx],
    ] as const) {
      expect(dump, `${onde}: a cifra não estava ligada — o resto não prova nada`).toMatch(/eutc\d\./);
    }
    for (const texto of [`Livro-${marca}`, `Conta-${marca}`, `Banco-${marca}`, `Onde-${marca}`, `Nota-${marca}`]) {
      expect(dumpLivro + dumpConta + dumpTx, `"${texto}" ficou em claro no banco`).not.toContain(texto);
    }

    // and comes back readable through the API
    const ov = await h.request(u.token, "GET", `/api/finance/overview?book=${livro}&month=2026-09`);
    expect(ov.json.book.name).toBe(`Livro-${marca}`);
    expect(ov.json.accounts[0].name).toBe(`Conta-${marca}`);
    expect(ov.json.accounts[0].institution).toBe(`Banco-${marca}`);
    expect(ov.json.transactions[0].party).toBe(`Onde-${marca}`);
    expect(ov.json.transactions[0].note).toBe(`Nota-${marca}`);
  });

  it("the export includes books, accounts and transactions, readable and without the neighbor's", async () => {
    const dono = await comPlano("Dono do export V3");
    const vizinho = await comPlano("Vizinho do export V3");
    const marca = randomUUID().slice(0, 8);

    const ov = await abrirFinanceiro(dono);
    const livro = ov.json.book.id as string;
    const conta = await criarConta(dono, livro, { kind: "checking", name: `ContaExp-${marca}` });
    await lancar(dono, livro, {
      kind: "expense",
      amount_cents: 77_00,
      occurred_on: "2026-09-09",
      account_id: conta.id,
      category: "food",
      party: `PartyExp-${marca}`,
    });

    const vov = await abrirFinanceiro(vizinho);
    await criarConta(vizinho, vov.json.book.id, { kind: "cash", name: "NAO DEVE APARECER V3" });

    const exp = await h.request(dono.token, "GET", "/api/auth/export");
    expect(exp.status).toBe(200);
    for (const chave of ["finance_books", "finance_accounts", "finance_transactions"] as const) {
      expect(exp.json[chave], `${chave} não está no JSON do export`).toBeDefined();
    }
    expect((exp.json.finance_accounts as any[])[0].name).toBe(`ContaExp-${marca}`);
    expect((exp.json.finance_transactions as any[])[0].party).toBe(`PartyExp-${marca}`);
    for (const linha of exp.json.finance_accounts as any[]) {
      expect(String(linha.name), "a conta saiu como ciphertext").not.toMatch(/^eutc\d\./);
    }
    expect(JSON.stringify(exp.json)).not.toContain("NAO DEVE APARECER V3");
  });

  it("deleting the user account leaves no book, account or transaction behind", async () => {
    const u = await comPlano("Quem vai embora");
    const ov = await abrirFinanceiro(u);
    const conta = await criarConta(u, ov.json.book.id, { kind: "checking", name: "Some junto" });
    await lancar(u, ov.json.book.id, {
      kind: "expense",
      amount_cents: 9_00,
      occurred_on: "2026-09-10",
      account_id: conta.id,
      category: "food",
    });

    const apagou = await h.request(u.token, "DELETE", "/api/auth/me", {});
    expect([200, 204]).toContain(apagou.status);

    for (const tabela of [
      "finance_books",
      "finance_accounts",
      "finance_transactions",
      "finance_subscriptions",
    ] as const) {
      const resto = await h.db
        .prepare(`SELECT COUNT(*) AS n FROM ${tabela} WHERE user_id = ?1`)
        .bind(u.id)
        .first<{ n: number }>();
      expect(resto?.n, `${tabela} ficou com linha de uma conta apagada`).toBe(0);
    }
  });
});

// ── export (LGPD) ──
describe("Finance · the export includes the subscriptions too", () => {
  it("comes out readable in GET /auth/export, with encryption on and without leaking the neighbor", async () => {
    // The button left Settings on 2026-09-03; the ROUTE stayed, and with it the promise that the export brings
    // everything that belongs to the person. A new table left out of the export does not vanish from the file: it
    // vanishes from the right to take one's own data away, and it vanishes SILENTLY, which is the worst way.
    const dono = await comPlano("Dona do export");
    const vizinho = await comPlano("Outra conta");

    const unico = `Streaming-${randomUUID().slice(0, 8)}`;
    const criada = await h.request(dono.token, "POST", "/api/finance/subscriptions", {
      ...NOVA,
      name: unico,
      card_label: "Cartão do export",
      note: "observação do export",
    });
    expect(criada.status).toBe(201);
    await h.request(vizinho.token, "POST", "/api/finance/subscriptions", { ...NOVA, name: "NAO DEVE APARECER" });

    // encryption really is on (CONTENT_KEK in the harness): without this the test would pass by accident over
    // plaintext and prove nothing about decrypting on export.
    const linha = await h.db
      .prepare("SELECT name, name_enc, enc FROM finance_subscriptions WHERE user_id = ?1")
      .bind(dono.id)
      .first<{ name: string; name_enc: string | null; enc: number }>();
    expect(linha?.enc, "a linha nasceu sem cifra — o resto do teste não provaria nada").toBe(1);
    expect(linha?.name_enc).toBeTruthy();
    expect(linha?.name).not.toBe(unico);

    const exp = await h.request(dono.token, "GET", "/api/auth/export");
    expect(exp.status).toBe(200);
    const assinaturas = exp.json.finance_subscriptions as Record<string, unknown>[] | undefined;
    expect(assinaturas, "finance_subscriptions não está no JSON do export").toBeDefined();
    expect(assinaturas).toHaveLength(1);

    const [a] = assinaturas!;
    expect(a!.name, "o nome saiu ilegível — num export de LGPD, dado ilegível é dado não entregue").toBe(unico);
    expect(a!.card_label).toBe("Cartão do export");
    expect(a!.note).toBe("observação do export");
    // ciphertext must not sit IN PLACE of the plaintext content
    for (const campo of ["name", "card_label", "note"] as const) {
      expect(String(a![campo]), `${campo} saiu como ciphertext`).not.toMatch(/^eutc1/);
    }
    // and the structural value/state came along
    expect(a!.amount_cents).toBe(10990);
    expect(a!.period).toBe("monthly");

    // CONTRACTS §9: nothing from the other account crosses over
    expect(JSON.stringify(exp.json)).not.toContain("NAO DEVE APARECER");
  });
});

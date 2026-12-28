// tests/finance.test.ts — FINANCEIRO V1: assinaturas recorrentes.
//
// O que este arquivo garante, além do CRUD:
//
//   • o acesso é por FEATURE, não pela chave do plano — sem plano, a prévia gratuita do mês
//     corrente (#90 A7); fora dela, o limite (o Assistente e outro livro seguem só com o plano);
//   • PERDER O PLANO NÃO APAGA NADA. É a promessa mais fácil de quebrar sem querer, porque o
//     caminho preguiçoso seria limpar a tabela no cancelamento. Reativar devolve tudo intacto;
//   • os três textos (nome, apelido do cartão, observação) são conteúdo do usuário e nascem
//     cifrados — o dump não pode ter o nome do serviço em claro (docs/ENCRYPTION.md);
//   • escopo por conta (CONTRACTS §9);
//   • o dinheiro é INTEIRO em centavos. Ponto flutuante soma errado, e soma de dinheiro é
//     justamente o número que a pessoa confere.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { localDay } from "../shared/statistics";
import { shiftMonth } from "../shared/finance/month";

/** Mês corrente no fuso da conta, o mesmo que o servidor usa para a prévia. */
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

describe("Financeiro · CRUD", () => {
  it("cria, lê, edita e apaga uma assinatura", async () => {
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

  it("assinatura sem data de cobrança é caso REAL, não erro", async () => {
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

  it("a lista põe quem cobra antes primeiro, e quem não tem data no fim", async () => {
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

  it("o valor é inteiro em centavos — nada de float", async () => {
    const u = await comPlano("Centavos");
    const quebrado = await h.request(u.token, "POST", "/api/finance/subscriptions", { ...NOVA, amount_cents: 109.9 });
    expect(quebrado.status).toBe(400);
  });
});

describe("Financeiro · o acesso é por feature, e o dado sobrevive a ele", () => {
  it("sem plano, a prévia gratuita: recorrentes funcionam; o livro extra é o limite", async () => {
    const u = await h.createUser("Grátis");
    expect((await h.request(u.token, "GET", "/api/finance/subscriptions")).status).toBe(200);
    expect((await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA)).status).toBe(201);
    const livro = await h.request(u.token, "POST", "/api/finance/books", { name: "Viagem", currency: "BRL" });
    expect(livro.status).toBe(422);
    expect(livro.json).toMatchObject({ error: "preview_limit", feature: "finance", limit: "finance_books" });
  });

  it("PERDER O PLANO NÃO APAGA NADA — e reativar devolve tudo", async () => {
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

    // as linhas continuam lá — o gate é de ACESSO, não de destruição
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

  it("§9 · a assinatura de uma conta não aparece nem se altera pela outra", async () => {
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

describe("Financeiro · cifra em repouso (docs/ENCRYPTION.md)", () => {
  it("nome, apelido do cartão e observação NÃO ficam em claro no banco", async () => {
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

    // e volta inteiro pela rota
    const lida = (await h.request(u.token, "GET", "/api/finance/subscriptions")).json.subscriptions[0];
    expect(lida.name).toBe(`${marca}-nome`);
    expect(lida.card_label).toBe(`${marca}-cartao`);
    expect(lida.note).toBe(`${marca}-nota`);
  });

  it("editar só o nome não corrompe os outros dois campos cifrados", async () => {
    // a armadilha: gravar um campo novo e deixar `enc` mentindo sobre os vizinhos
    const u = await comPlano("Reedita");
    const id = (await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA)).json.subscription.id;
    const r = await h.request(u.token, "PATCH", `/api/finance/subscriptions/${id}`, { name: "Claude" });
    expect(r.status).toBe(200);
    expect(r.json.subscription.name).toBe("Claude");
    expect(r.json.subscription.card_label).toBe("Visa pessoal");
    expect(r.json.subscription.note).toBe("renova sozinho");
  });
});

describe("Financeiro · autenticação antes de autorização", () => {
  // Ao montar a rota eu esqueci o requireAuth e TODA chamada virou 500 — o bind estourava com
  // `userId` indefinido. O sintoma escondeu a causa: o gate de plano parecia estar funcionando
  // (nada passava), mas a porta de autenticação não existia. São duas camadas, nesta ordem, e a
  // de feature nunca pode ser a única.
  it("o grupo /finance tem requireAuth, e ele vem ANTES do route", () => {
    const index = readFileSync("worker/index.ts", "utf8");
    const usa = index.indexOf('api.use("/finance/*", requireAuth);');
    const monta = index.indexOf('api.route("/finance", financeRoutes);');
    expect(usa, "/finance sem requireAuth").toBeGreaterThan(-1);
    expect(monta).toBeGreaterThan(-1);
    expect(usa, "requireAuth precisa ser registrado antes do route").toBeLessThan(monta);
  });
});

// ── V3 · o livro, as contas e as movimentações ──────────────────────────────────────
//
// O que este bloco garante, e por que cada coisa importa:
//
//   • TRANSFERÊNCIA NÃO É GASTO. Pagar a fatura do cartão move dinheiro de lugar; o gasto foi a
//     compra, no dia em que aconteceu. Se um dia alguém "simplificar" a transferência para um par
//     de linhas (saída aqui, entrada ali), o mês passa a contar o mesmo dinheiro duas vezes —
//     em silêncio, e num número que a pessoa confere.
//   • O SALDO É DERIVADO, nunca um campo que alguém atualiza. Saldo gravado é saldo que diverge.
//   • Escopo por conta (CONTRACTS §9) nas três tabelas novas.
//   • Cifra em repouso nas três (docs/ENCRYPTION.md) e export legível (LGPD).
//   • O livro é um universo FECHADO: conta de um livro não entra em movimentação de outro.

const LIVRO_PADRAO = undefined as unknown as string; // "sem book" = o padrão, criado sob demanda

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

describe("Financeiro V3 · o livro padrão nasce sozinho e adota o passado", () => {
  it("a primeira leitura cria o livro, e a assinatura de 0050 entra nele", async () => {
    const u = await comPlano("Dono do livro");

    // uma assinatura criada ANTES de existir livro nenhum (o caso de quem já usava a V1)
    const antes = await h.request(u.token, "POST", "/api/finance/subscriptions", NOVA);
    expect(antes.status).toBe(201);
    await h.db.prepare("UPDATE finance_subscriptions SET book_id = NULL WHERE user_id = ?1").bind(u.id).run();

    const ov = await abrirFinanceiro(u);
    expect(ov.status).toBe(200);
    expect(ov.json.book.is_default).toBe(true);
    // o nome fica VAZIO de propósito: quem chama de "Pessoal" é a tela, no idioma de quem lê
    expect(ov.json.book.name).toBe("");
    expect(ov.json.subscriptions).toHaveLength(1);

    const adotada = await h.db
      .prepare("SELECT book_id FROM finance_subscriptions WHERE user_id = ?1")
      .bind(u.id)
      .first<{ book_id: string | null }>();
    expect(adotada?.book_id, "a assinatura de 0050 ficou órfã").toBe(ov.json.book.id);
  });

  it("o ÚLTIMO livro não se apaga — conta sem livro nenhum não é um estado, é uma tela que some", async () => {
    const u = await comPlano("Dono do único livro");
    const ov = await abrirFinanceiro(u);
    const apagar = await h.request(u.token, "DELETE", `/api/finance/books/${ov.json.book.id}`);
    expect(apagar.status).toBe(422);
    expect(apagar.json.error).toBe("last_book");
  });

  it("a MOEDA é do livro, e trocá-la não converte nem toca em valor gravado", async () => {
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
    // o número é o MESMO: trocar a moeda é máscara. Converter sem cotação seria inventar um valor.
    expect(depois.json.transactions[0].amount_cents).toBe(25_00);
    expect(depois.json.accounts[0].balance_cents).toBe(75_00);
  });
});

describe("Financeiro V3 · a matemática do dinheiro", () => {
  it("o saldo é DERIVADO: abertura + entradas − saídas − enviadas + recebidas", async () => {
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

    // e nenhuma coluna guarda saldo: saldo gravado é saldo que diverge do histórico
    const colunas = await h.db.prepare("PRAGMA table_info(finance_accounts)").all<{ name: string }>();
    const nomes = colunas.results.map((c) => c.name);
    expect(nomes).toContain("opening_cents");
    expect(nomes, "nasceu uma coluna de saldo — ela vai divergir do histórico").not.toContain("balance_cents");
  });

  it("PAGAR A FATURA baixa o cartão sem contar o gasto de novo", async () => {
    // O erro que este teste existe pra impedir: a compra no crédito já contou como gasto no dia
    // em que aconteceu. Se pagar a fatura também contar, o mês inteiro fica com o dobro do gasto
    // — e a pessoa só descobre conferindo à mão, que é justamente o que ela veio evitar aqui.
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
    // limite de crédito NÃO é dinheiro: o cartão não entra no saldo disponível
    expect(cartaoAgora.balance_cents).toBeNull();

    // paga a fatura: transferência da corrente PARA o cartão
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

    // e o GASTO do mês continua sendo só as duas compras — o pagamento não é gasto novo
    const gastos = (pago.json.transactions as any[]).filter((t) => t.kind === "expense");
    expect(gastos.reduce((n, t) => n + t.amount_cents, 0)).toBe(184_90 + 109_90);
  });

  it("transferência não ganha categoria, e não pode ir pra própria conta nem pra outro livro", async () => {
    const u = await comPlano("Transferidor");
    const ov = await abrirFinanceiro(u);
    const livro = ov.json.book.id as string;
    const a = await criarConta(u, livro, { kind: "checking", name: "A" });
    const b = await criarConta(u, livro, { kind: "savings", name: "B" });

    // categoria mandada numa transferência é DESCARTADA: transferência não é gasto, então não
    // tem "onde o dinheiro foi" — deixá-la entrar poluiria a barra de gastos com dinheiro que
    // não saiu de lugar nenhum.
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

    // outro livro: o universo é fechado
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

  it("apagar a conta leva as movimentações dela e solta quem apontava pra ela", async () => {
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

describe("Financeiro V3 · escopo por conta (CONTRACTS §9)", () => {
  it("nem o livro, nem a conta, nem a movimentação do vizinho aparecem ou se alteram", async () => {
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

    // o vizinho não lê o meu livro nem por id
    const espiar = await h.request(vizinho.token, "GET", `/api/finance/overview?book=${livro}&month=2026-09`);
    expect(espiar.status).toBe(404);

    // nem altera nem apaga o que é meu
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

  it("sem plano, só o mês corrente: outro mês é o limite no servidor — e o dado sobrevive", async () => {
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
    // Leitura: o panorama sem mês é o do mês corrente; outro mês é o limite.
    const corrente = await h.request(u.token, "GET", "/api/finance/overview");
    expect(corrente.status).toBe(200);
    expect(corrente.json).toMatchObject({ month: mes, transactions: [] });
    expect((await abrirFinanceiro(u)).json).toMatchObject(limite);
    expect((await h.request(u.token, "GET", "/api/finance/books")).status).toBe(200);
    // Escrita: no mês corrente vale; fora dele (criar, mover, editar ou apagar o antigo) não.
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

    // PERDER O PLANO NÃO APAGA NADA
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

describe("Financeiro V3 · cifra em repouso e export (docs/ENCRYPTION.md, LGPD)", () => {
  it("nome do livro, nome/instituição da conta e contraparte/observação da movimentação não ficam em claro", async () => {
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

    // e volta legível pela API
    const ov = await h.request(u.token, "GET", `/api/finance/overview?book=${livro}&month=2026-09`);
    expect(ov.json.book.name).toBe(`Livro-${marca}`);
    expect(ov.json.accounts[0].name).toBe(`Conta-${marca}`);
    expect(ov.json.accounts[0].institution).toBe(`Banco-${marca}`);
    expect(ov.json.transactions[0].party).toBe(`Onde-${marca}`);
    expect(ov.json.transactions[0].note).toBe(`Nota-${marca}`);
  });

  it("o export leva livros, contas e movimentações — legíveis, e sem o vizinho", async () => {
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

  it("apagar a conta do usuário não deixa livro, conta nem movimentação para trás", async () => {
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

// ── export (LGPD) ───────────────────────────────────────────────────────────────────────────
describe("Financeiro · o export leva as assinaturas junto", () => {
  it("sai legível em GET /auth/export, com a cifra ligada e sem vazar o vizinho", async () => {
    // O botão saiu de Ajustes em 2026-09-03; a ROTA ficou, e com ela a promessa de que o export
    // traz tudo o que é da pessoa. Tabela nova de fora do export não some do arquivo: some do
    // direito de levar os próprios dados embora — e some em SILÊNCIO, que é o pior jeito.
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

    // a cifra está mesmo ligada (CONTENT_KEK no harness): sem isto o teste passaria por acidente
    // sobre texto claro e não provaria nada sobre decifrar no export.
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
    // ciphertext não pode ficar NO LUGAR do conteúdo claro
    for (const campo of ["name", "card_label", "note"] as const) {
      expect(String(a![campo]), `${campo} saiu como ciphertext`).not.toMatch(/^eutc1/);
    }
    // e o valor/estado estrutural veio junto
    expect(a!.amount_cents).toBe(10990);
    expect(a!.period).toBe("monthly");

    // CONTRACTS §9: nada da outra conta atravessa
    expect(JSON.stringify(exp.json)).not.toContain("NAO DEVE APARECER");
  });
});

// tests/cryptoState.test.ts — Falha A (estado persistente da cifra, migrations/0024) e Falha B
// (falha alta em vez de campo vazio) da revisão de segurança pré-produção (docs/ENCRYPTION.md).
//
// Cobre exatamente o que o briefing desta rodada pede como teste obrigatório:
//   • 'off' + KEK ausente: comportamento legado intacto (dev sem segredo continua funcionando).
//   • 'active' + KEK ausente: leitura devolve 503 `encrypted_content_unavailable`; ESCRITA é
//     recusada (nova E sobre linha já cifrada); nenhuma linha em claro nova aparece no banco.
//   • a transição 'off' → 'active' funciona pela rota admin protegida (segredo + timing-safe);
//     'active' → 'off' não existe por rota nem por qualquer efeito de código.
//   • a rota de ativação recusa sem o segredo certo e recusa ligar sem CONTENT_KEK configurada.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { __resetCryptoCachesForTests, ContentCryptoUnavailableError } from "../worker/lib/contentCrypto";
import { decryptPlannerText, type PlannerTextRow } from "../worker/lib/sourceCrypto";

const KEK = randomBytes(32).toString("base64");
const ADMIN_SECRET = `segredo-de-teste-${randomBytes(8).toString("hex")}`;

// worker/middleware/ratelimit.ts conta por IP (CF-Connecting-IP; "local" quando ausente) — sem um
// IP distinto por describe, todas as chamadas deste ARQUIVO cairiam no mesmo balde "local" (o
// limitador em memória é module-level, sobrevive entre describes/harnesses no mesmo processo) e
// estourariam o teto de 10/5min só de rodar a suíte. Um IP sintético por describe isola cada grupo,
// como esperaríamos de operadores reais batendo de máquinas diferentes.
const adminHeaders = (secret: string, ip: string) => ({ "x-crypto-admin-secret": secret, "CF-Connecting-IP": ip });

describe("estado da cifra · 'off' + KEK ausente (legado intacto)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness(); // sem CONTENT_KEK, sem CRYPTO_ADMIN_SECRET — dev local puro
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("escreve e lê em claro normalmente — nada muda pra quem não ligou nada", async () => {
    const user = await h.createUser("Legado");
    const created = await h.request(user.token, "POST", "/api/writing", { kind: "page", title: "T", body: "B" });
    expect(created.status).toBe(201);
    expect(created.json.page.title).toBe("T");
    expect(created.json.page.enc).toBe(false);

    const row = await h.db
      .prepare("SELECT title, enc FROM note_pages WHERE id = ?1")
      .bind(created.json.page.id)
      .first<{ title: string; enc: number }>();
    expect(row!.title).toBe("T");
    expect(row!.enc).toBe(0);
  });

  it("a rota de ativação recusa: sem CONTENT_KEK, nem o segredo certo liga nada", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders("qualquer-coisa", "10.0.0.1"),
    );
    // sem CRYPTO_ADMIN_SECRET configurado neste ambiente, a rota NUNCA autoriza (fail-closed) —
    // 403 antes mesmo de checar a KEK.
    expect(res.status).toBe(403);
  });
});

describe("estado da cifra · rota admin de ativação (proteção)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("GET /admin/crypto/state sem segredo é recusado", async () => {
    const res = await h.request(null, "GET", "/api/admin/crypto/state", undefined, { "CF-Connecting-IP": "10.0.0.2" });
    expect(res.status).toBe(403);
  });

  it("GET /admin/crypto/state com segredo ERRADO é recusado", async () => {
    const res = await h.request(
      null,
      "GET",
      "/api/admin/crypto/state",
      undefined,
      adminHeaders("chave-errada", "10.0.0.2"),
    );
    expect(res.status).toBe(403);
  });

  it("GET /admin/crypto/state com o segredo CERTO devolve 'off' (estado inicial)", async () => {
    const res = await h.request(
      null,
      "GET",
      "/api/admin/crypto/state",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.2"),
    );
    expect(res.status).toBe(200);
    expect(res.json.state).toBe("off");
    expect(res.json.content_kek_present).toBe(true);
  });

  it("POST /admin/crypto/activate sem o segredo certo é recusado — estado continua 'off'", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders("chave-errada", "10.0.0.2"),
    );
    expect(res.status).toBe(403);
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state!.state).toBe("off");
  });

  it("POST /admin/crypto/activate com o segredo certo liga 'active' — e é idempotente", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.2"),
    );
    expect(res.status).toBe(200);
    expect(res.json.state).toBe("active");

    const state = await h.db
      .prepare("SELECT state, activated_at FROM app_crypto_state WHERE id = 1")
      .first<{ state: string; activated_at: string }>();
    expect(state!.state).toBe("active");
    expect(state!.activated_at).not.toBeNull();

    // chamar de novo não quebra nem regride — permanece 'active' (transição é de mão única)
    const again = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.2"),
    );
    expect(again.status).toBe(200);
    expect(again.json.state).toBe("active");
  });

  it("não existe rota pra desativar — 'active' → 'off' não acontece por HTTP nenhum", async () => {
    // nenhuma rota deste tipo existe no app inteiro; cai no 404 genérico de /api/*
    const attempts = [
      await h.request(null, "POST", "/api/admin/crypto/deactivate", undefined, adminHeaders(ADMIN_SECRET, "10.0.0.2")),
      await h.request(null, "PUT", "/api/admin/crypto/state", { state: "off" }, adminHeaders(ADMIN_SECRET, "10.0.0.2")),
      await h.request(
        null,
        "POST",
        "/api/admin/crypto/activate",
        { state: "off" },
        adminHeaders(ADMIN_SECRET, "10.0.0.2"),
      ),
    ];
    expect(attempts[0]!.status).toBe(404);
    expect(attempts[1]!.status).toBe(404);
    // o 3º chama a rota real de ativar (que só sabe ligar) — mandar {state:"off"} no corpo não
    // tem efeito nenhum (a rota nem lê o corpo); confirma que o estado continua 'active'.
    expect(attempts[2]!.status).toBe(200);
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state!.state).toBe("active");
  });
});

describe("estado da cifra · ativar SEM CONTENT_KEK configurada é recusado", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CRYPTO_ADMIN_SECRET: ADMIN_SECRET }); // segredo de admin, mas SEM KEK
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("422 content_kek_missing — ativar sem chave brickaria a conta na hora", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.3"),
    );
    expect(res.status).toBe(422);
    expect(res.json.error).toBe("content_kek_missing");
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state!.state).toBe("off");
  });
});

describe("estado da cifra · 'active' + KEK ausente (falha fechada — o mais importante desta rodada)", () => {
  let h: Harness;
  let user: TestUser;
  let pageId: string;

  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });

    const activate = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.4"),
    );
    expect(activate.status).toBe(200);
    expect(activate.json.state).toBe("active");

    user = await h.createUser("AtivaSemChaveDepois");
    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Antes",
      body: "de sumir a chave",
    });
    expect(created.status).toBe(201);
    pageId = created.json.page.id as string;
    const row = await h.db.prepare("SELECT enc FROM note_pages WHERE id = ?1").bind(pageId).first<{ enc: number }>();
    expect(row!.enc, "confirma que cifrou de verdade antes da chave sumir").toBe(1);

    // simula "novo deploy sem o segredo": um isolate novo não teria cache nenhum. As chamadas
    // abaixo usam requestWithEnv (CONTENT_KEK ausente) — sem resetar o cache, o dek já resolvido
    // pra este usuário ficaria em memória e mascararia exatamente o cenário que este teste prova.
    __resetCryptoCachesForTests();
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("leitura falha alto: 503 encrypted_content_unavailable — NUNCA campo vazio", async () => {
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "GET", "/api/writing");
    expect(res.status).toBe(503);
    expect(res.json.error).toBe("encrypted_content_unavailable");
  });

  it("escrita NOVA é recusada — nenhuma linha em claro aparece no banco", async () => {
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Tentativa sem chave",
      body: "não pode virar claro",
    });
    expect(res.status).toBe(503);
    expect(res.json.error).toBe("encrypted_content_unavailable");

    const leaked = await h.db
      .prepare("SELECT COUNT(*) AS n FROM note_pages WHERE title = ?1")
      .bind("Tentativa sem chave")
      .first<{ n: number }>();
    expect(leaked!.n, "nenhuma linha em claro com este título deve existir").toBe(0);
  });

  it("escrita sobre linha JÁ CIFRADA também é recusada — não sobrescreve com claro", async () => {
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "PATCH", `/api/writing/${pageId}`, {
      title: "Sobrescrita indevida",
    });
    expect(res.status).toBe(503);

    const row = await h.db
      .prepare("SELECT title, enc FROM note_pages WHERE id = ?1")
      .bind(pageId)
      .first<{ title: string; enc: number }>();
    expect(row!.title, "coluna clara não pode ter recebido nada").toBe("");
    expect(row!.enc, "continua marcada como cifrada").toBe(1);
  });

  it("usuário NOVO (nunca teve DEK) também é bloqueado — 'active' vale pra conta nenhuma escapar", async () => {
    const newUser = await h.createUser("NuncaTeveChave");
    const res = await h.requestWithEnv({ CONTENT_KEK: undefined }, newUser.token, "POST", "/api/writing", {
      kind: "page",
      title: "Não pode nascer claro",
      body: "x",
    });
    expect(res.status).toBe(503);
    const row = await h.db
      .prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1")
      .bind(newUser.id)
      .first<{ n: number }>();
    expect(row!.n, "nenhuma linha criada pra esta conta").toBe(0);
    const key = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1")
      .bind(newUser.id)
      .first<{ n: number }>();
    expect(key!.n, "nem uma DEK deveria ter sido criada").toBe(0);
  });

  it("com a KEK de volta, tudo continua legível — a tentativa sem chave não corrompeu nada", async () => {
    const res = await h.request(user.token, "GET", "/api/writing"); // harness original, KEK presente
    expect(res.status).toBe(200);
    const page = (res.json.pages as any[]).find((p) => p.id === pageId);
    expect(page.title).toBe("Antes");
    expect(page.body).toBe("de sumir a chave");
  });
});

// SENTINELA (2026-08-25) — a recusa da camada de baixo não pode ser desfeita por um leitor.
//
// `getOrCreateDek()` lança ContentCryptoUnavailableError de propósito e worker/index.ts converte em
// 503. Mas `decryptPlannerText()` chamava getOrCreateDek DENTRO de um `try { … } catch { return {} }`
// — o catch engolia a recusa e devolvia `{}`. Efeito visível: a matéria voltava SEM NOME, porque o
// `label` mora no sidecar cifrado (splitPlannerConfig). Indistinguível de matéria que nunca teve
// nome: falha de cifra virando estado de produto aparentemente válido.
//
// POR QUE ESTE TESTE É DIRETO NA FUNÇÃO, e não numa rota. A primeira versão batia em
// GET /api/sources e passou VERDE mesmo com o bug presente — porque a rota decifra o TÍTULO da
// fonte antes de chegar no sidecar, e `decryptTitle` nunca teve try: ele já lança e a rota já
// devolve 503. O teste media o irmão certo pelo motivo errado. Qualquer sentinela deste defeito
// precisa isolar a função, senão prova o vizinho.
describe("estado da cifra · o sidecar do config não pode engolir a recusa (regressão)", () => {
  let h: Harness;
  let user: TestUser;
  let row: PlannerTextRow;

  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });

    const activate = await h.request(
      null,
      "POST",
      "/api/admin/crypto/activate",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.0.0.5"),
    );
    expect(activate.status).toBe(200);

    user = await h.createUser("SidecarSemChave");
    const created = await h.request(user.token, "POST", "/api/sources", { type: "planner", title: "Estudos" });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;

    // o `label` da matéria é expressão pessoal: splitPlannerConfig o tira do config_json e manda
    // pro sidecar cifrado. `key` e `color` são estrutura e ficam em claro.
    const added = await h.request(user.token, "PATCH", `/api/sources/${sourceId}/planner-config`, {
      op: "add_discipline",
      discipline: { key: "calc2", label: "Cálculo II", color: "#8AA1C6" },
    });
    expect(added.status).toBe(200);

    row = (await h.db
      .prepare(
        "SELECT id, user_id, planner_conv, planner_enc, planner_text_json, planner_text_enc FROM sources WHERE id = ?1",
      )
      .bind(sourceId)
      .first<PlannerTextRow>())!;
    expect(row.planner_enc, "confirma que o sidecar cifrou antes da chave sumir").toBe(1);

    __resetCryptoCachesForTests();
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("KEK ausente: LANÇA — nunca devolve {} (a matéria de volta sem nome)", async () => {
    const semChave = { CONTENT_KEK: undefined } as unknown as Parameters<typeof decryptPlannerText>[1];
    await expect(
      decryptPlannerText(h.db, semChave, "sources", row),
      "engolir a recusa devolveria {} e a matéria voltaria anônima",
    ).rejects.toBeInstanceOf(ContentCryptoUnavailableError);
  });

  it("com a KEK presente, o nome da matéria volta — a recusa não é um catch-all", async () => {
    const comChave = { CONTENT_KEK: KEK } as unknown as Parameters<typeof decryptPlannerText>[1];
    const text = await decryptPlannerText(h.db, comChave, "sources", row);
    expect(text.disciplines?.calc2?.label).toBe("Cálculo II");
  });
});

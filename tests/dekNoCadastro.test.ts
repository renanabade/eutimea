// tests/dekNoCadastro.test.ts — A CHAVE DA CONTA NASCE COM A CONTA, NÃO COM O CONTEÚDO.
//
// Até 2026-09-02 a DEK de cada conta era criada por CARONA: o cadastro semeava cinco pastas padrão
// e cifrar o nome delas chamava `getOrCreateDek` de passagem. Nunca foi decisão — foi efeito
// colateral. Quando as pastas padrão saíram (a conta passou a nascer vazia), a chave passaria a
// nascer só no primeiro conteúdo que a pessoa criasse.
//
// Por que isso importa mais do que parece: o caminho de criar a DEK tem uma ORDEM CRÍTICA — ele
// grava em `content_keys`, cuja user_id tem FK pra `users`. Chamá-lo antes do INSERT do usuário
// devolvia "D1_ERROR: FOREIGN KEY constraint failed", e isso já derrubou TODO cadastro novo em
// produção com 500 (2026-08-05). Enquanto a criação da chave acontece NO CADASTRO, esse erro
// aparece na porta, alto, no primeiro teste de fumaça. Movido para "a primeira vez que a pessoa
// criar qualquer coisa", ele vira um erro silencioso no meio do uso — e numa conta que já entrou.
//
// Este arquivo existe pra impedir estruturalmente que a existência da chave volte a depender de
// algum conteúdo inicial ser criado. Cobre os DOIS caminhos de criação de conta (senha e Google),
// porque os dois semeavam as pastas e os dois herdavam a carona.

import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { registeredUser, makeHarness } from "./helpers/worker";

afterEach(() => vi.unstubAllGlobals());

const KEK = randomBytes(32).toString("base64");
const SENHA = "uma-senha-bem-longa-de-dek-2026";

function googleTokenInfo(sub: string, email: string) {
  return {
    aud: "google-client-dek",
    iss: "https://accounts.google.com",
    sub,
    email,
    email_verified: "true",
    name: "Sem Conteúdo",
    exp: String(Math.floor(Date.now() / 1000) + 300),
  };
}

/** A prova completa: a conta tem chave E não tem nada dentro. As duas metades juntas, senão o
 *  teste passaria numa conta que voltou a ganhar a chave de carona em algum conteúdo semeado. */
async function contaComChaveESemConteudo(h: Awaited<ReturnType<typeof makeHarness>>, userId: string, caminho: string) {
  const chave = await h.db
    .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
    .bind(userId)
    .first<{ n: number }>();
  expect(chave!.n, `${caminho}: a conta nasceu SEM a própria DEK`).toBe(1);

  for (const tabela of ["categories", "sources", "source_items"]) {
    const linhas = await h.db
      .prepare(`SELECT COUNT(*) AS n FROM ${tabela} WHERE user_id = ?1`)
      .bind(userId)
      .first<{ n: number }>();
    expect(linhas!.n, `${caminho}: a conta nasceu com ${tabela} — se a chave veio daí, ela voltou a ser carona`).toBe(
      0,
    );
  }
}

describe("CONTRATO · a DEK nasce no cadastro, sem depender de conteúdo inicial", () => {
  it("cadastro por SENHA: conta com zero categorias e zero fontes já tem a própria chave", async () => {
    const h = await makeHarness({ CONTENT_KEK: KEK });
    try {
      const email = `dek-senha-${Date.now()}@exemplo.com`;
      const r = await h.request(null, "POST", "/api/auth/register", {
        email,
        password: SENHA,
        display_name: "Sem Conteúdo",
        locale: "pt",
      });
      expect(r.status).toBe(201); // era 500 quando a ordem cifra→INSERT estava trocada
      await contaComChaveESemConteudo(h, (await registeredUser(h, email)).id, "senha");
    } finally {
      await h.dispose();
    }
  });

  it("cadastro pelo GOOGLE: mesma garantia — ele semeava as mesmas pastas e herdava a mesma carona", async () => {
    const h = await makeHarness({ CONTENT_KEK: KEK, GOOGLE_CLIENT_ID: "google-client-dek" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(googleTokenInfo("sub-dek", `dek-google-${Date.now()}@exemplo.com`))),
    );
    try {
      const r = await h.request(null, "POST", "/api/auth/google", {
        credential: "id-token",
        locale: "pt",
        time_zone: "America/Sao_Paulo",
      });
      expect(r.status).toBe(200);
      await contaComChaveESemConteudo(h, r.json.user.id as string, "google");
    } finally {
      await h.dispose();
    }
  });

  it("cada conta ganha a PRÓPRIA chave, nunca a da outra (CONTRACTS §9)", async () => {
    const h = await makeHarness({ CONTENT_KEK: KEK });
    try {
      const ids: string[] = [];
      for (const nome of ["uma", "outra"]) {
        const email = `dek-${nome}-${Date.now()}@exemplo.com`;
        const r = await h.request(null, "POST", "/api/auth/register", {
          email,
          password: SENHA,
          locale: "pt",
        });
        expect(r.status).toBe(201);
        ids.push((await registeredUser(h, email)).id);
      }
      const linhas = (
        await h.db
          .prepare("SELECT user_id, wrapped_key FROM content_keys WHERE user_id IN (?1, ?2)")
          .bind(ids[0], ids[1])
          .all<{ user_id: string; wrapped_key: string }>()
      ).results;
      expect(linhas.length).toBe(2);
      expect(new Set(linhas.map((l) => l.wrapped_key)).size, "duas contas dividindo a mesma chave").toBe(2);
    } finally {
      await h.dispose();
    }
  });

  // A guarda ESTRUTURAL. As três acima provam o resultado; esta prova a CAUSA — que a chave é
  // criada de propósito, por uma chamada explícita, e não como efeito de cifrar algo. Sem ela,
  // alguém pode reintroduzir uma semeadura qualquer, apagar a chamada explícita, e os testes de
  // resultado seguiriam verdes até o dia em que essa semeadura também sair.
  it("os dois caminhos chamam getOrCreateDek EXPLICITAMENTE (a chave não é efeito colateral)", () => {
    const auth = readFileSync("worker/routes/auth.ts", "utf8");
    const chamadas = auth.match(/await getOrCreateDek\(/g) ?? [];
    expect(chamadas.length, "esperado uma chamada explícita em /register e outra no cadastro Google").toBe(2);
    expect(auth).toContain('import { getOrCreateDek } from "../lib/contentCrypto";');
  });
});

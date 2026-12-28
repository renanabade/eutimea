// tests/dekNoCadastro.test.ts: THE ACCOUNT KEY IS BORN WITH THE ACCOUNT, NOT WITH CONTENT.
//
// Until 2026-09-02 each account's DEK was created by PIGGYBACK: signup seeded five default folders, and encrypting
// their names called `getOrCreateDek` in passing. It was never a decision, it was a side effect. When the default
// folders were removed (the account started being born empty), the key would be born only with the first content
// the person created.
//
// Why this matters more than it seems: the path that creates the DEK has a CRITICAL ORDER: it writes to
// `content_keys`, whose user_id has an FK to `users`. Calling it before the user INSERT returned "D1_ERROR: FOREIGN
// KEY constraint failed", which already took down EVERY new signup in production with a 500 (2026-08-05). While key
// creation happens AT SIGNUP, that error shows at the door, loudly, in the first smoke test. Moved to "the first
// time the person creates anything", it becomes a silent error in the middle of use, on an account already in.
//
// This file exists to structurally prevent the key's existence from depending on some initial content being created
// again. It covers BOTH account creation paths (password and Google), because both seeded the folders and both
// inherited the piggyback.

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

/**
 * The full proof: the account has a key AND has nothing inside. Both halves together, otherwise the test would pass
 * on an account that got the key by piggyback on some seeded content again.
 */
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

describe("CONTRACT · the DEK is born at signup, without depending on initial content", () => {
  it("PASSWORD signup: an account with zero categories and zero sources already has its own key", async () => {
    const h = await makeHarness({ CONTENT_KEK: KEK });
    try {
      const email = `dek-senha-${Date.now()}@exemplo.com`;
      const r = await h.request(null, "POST", "/api/auth/register", {
        email,
        password: SENHA,
        display_name: "Sem Conteúdo",
        locale: "pt",
      });
      expect(r.status).toBe(201); // was a 500 when the encrypt→INSERT order was swapped
      await contaComChaveESemConteudo(h, (await registeredUser(h, email)).id, "senha");
    } finally {
      await h.dispose();
    }
  });

  it("GOOGLE signup: same guarantee; it seeded the same folders and inherited the same piggyback", async () => {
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

  it("each account gets its OWN key, never another's (CONTRACTS §9)", async () => {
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

  // The STRUCTURAL guard. The three above prove the result; this one proves the CAUSE: the key is created on
  // purpose, by an explicit call, and not as a side effect of encrypting something. Without it, someone could
  // reintroduce some seeding, delete the explicit call, and the result tests would stay green until the day that
  // seeding is also removed.
  it("both paths call getOrCreateDek EXPLICITLY (the key is not a side effect)", () => {
    const auth = readFileSync("worker/routes/auth.ts", "utf8");
    const chamadas = auth.match(/await getOrCreateDek\(/g) ?? [];
    expect(chamadas.length, "esperado uma chamada explícita em /register e outra no cadastro Google").toBe(2);
    expect(auth).toContain('import { getOrCreateDek } from "../lib/contentCrypto";');
  });
});

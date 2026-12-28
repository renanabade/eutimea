// tests/contentCrypto.test.ts — módulo puro do regime 'server' (worker/lib/contentCrypto.ts):
// KEK/DEK por conta, cache por isolate, idempotência da DEK (UNIQUE(user_id,scope), 0019/0021),
// AAD por linha+campo. Fala direto com o módulo (sem HTTP) — o contrato das ROTAS que usam isto
// (POST/PATCH/GET/backfill de note_pages) é coberto em tests/writingCrypto.test.ts.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes as nodeRandomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { getOrCreateDek, contentCryptoEnabled, encryptField, decryptField } from "../worker/lib/contentCrypto";
import type { Env } from "../worker/env";

const KEK = nodeRandomBytes(32).toString("base64");

let h: Harness;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: KEK });
});
afterAll(async () => {
  await h.dispose();
});

const envWith = (kek?: string): Env => ({ CONTENT_KEK: kek }) as Env;

describe("contentCryptoEnabled", () => {
  it("desligada sem CONTENT_KEK (ausente ou vazia); ligada com uma presente", () => {
    expect(contentCryptoEnabled({} as Env)).toBe(false);
    expect(contentCryptoEnabled({ CONTENT_KEK: "" } as Env)).toBe(false);
    expect(contentCryptoEnabled({ CONTENT_KEK: KEK } as Env)).toBe(true);
  });
});

describe("getOrCreateDek", () => {
  it("sem CONTENT_KEK volta null — cifra desligada, quem chama decide gravar em claro", async () => {
    const user = await h.createUser("SemChave");
    const dek = await getOrCreateDek(h.db, envWith(undefined), user.id);
    expect(dek).toBeNull();
  });

  it("cria a DEK na primeira vez e grava em content_keys(scope='server')", async () => {
    const user = await h.createUser("Cria");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    expect(dek).not.toBeNull();
    const row = await h.db
      .prepare("SELECT wrapped_key FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(user.id)
      .first<{ wrapped_key: string }>();
    expect(row?.wrapped_key).toMatch(/^eutk1\./);
  });

  it("é idempotente por chamada repetida: mesma instância de CryptoKey, não duplica a linha", async () => {
    const user = await h.createUser("Idempotente");
    const dek1 = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const dek2 = await getOrCreateDek(h.db, envWith(KEK), user.id);
    expect(dek2).toBe(dek1); // veio do cache em memória do isolate — não refez SELECT nem INSERT
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(user.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("usuários diferentes têm DEKs diferentes — um não decifra o conteúdo do outro", async () => {
    const x = await h.createUser("X");
    const y = await h.createUser("Y");
    const dekX = await getOrCreateDek(h.db, envWith(KEK), x.id);
    const dekY = await getOrCreateDek(h.db, envWith(KEK), y.id);
    const payload = await encryptField("segredo do X", dekX!, "note_pages", "linha-1", "title");
    expect(await decryptField(payload, dekX!, "note_pages", "linha-1", "title")).toBe("segredo do X");
    await expect(decryptField(payload, dekY!, "note_pages", "linha-1", "title")).rejects.toThrow();
  });

  // Simula o caminho "outro isolate/outra requisição JÁ criou a DEK desta conta": em vez de
  // depender do cache em memória (que mascararia isto), grava a corrupção direto no banco pra
  // um usuário nunca antes visto — prova que getOrCreateDek LÊ a linha existente (não a ignora
  // silenciosamente criando uma nova por cima, o que destruiria a semântica de idempotência).
  it("lê a linha JÁ existente em vez de sobrescrever — wrapped_key corrompida propaga erro, não substitui em silêncio", async () => {
    const user = await h.createUser("Corrompido");
    await h.db
      .prepare("INSERT INTO content_keys (id, user_id, scope, wrapped_key) VALUES (?1, ?2, 'server', ?3)")
      .bind("ck-corrompida", user.id, "isto-nao-e-um-envelope-valido")
      .run();
    await expect(getOrCreateDek(h.db, envWith(KEK), user.id)).rejects.toThrow();
    // continua exatamente 1 linha (não criou uma segunda por cima da corrompida)
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1")
      .bind(user.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("payload de campo (regime server) · AAD por linha e campo", () => {
  it("round-trip com unicode, emoji e texto longo", async () => {
    const user = await h.createUser("RoundTrip");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    for (const plain of ["", "café com açúcar 🍰", "linha1\nlinha2", "z".repeat(50_000)]) {
      const payload = await encryptField(plain, dek!, "note_pages", "pagina-rt", "body");
      expect(await decryptField(payload, dek!, "note_pages", "pagina-rt", "body")).toBe(plain);
    }
  });

  it("transplantar ciphertext entre LINHAS ou CAMPOS falha (AAD amarra os dois)", async () => {
    const user = await h.createUser("Aad");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const payload = await encryptField("conteúdo da página 1", dek!, "note_pages", "pagina-1", "title");
    await expect(decryptField(payload, dek!, "note_pages", "pagina-2", "title")).rejects.toThrow();
    await expect(decryptField(payload, dek!, "note_pages", "pagina-1", "body")).rejects.toThrow();
    expect(await decryptField(payload, dek!, "note_pages", "pagina-1", "title")).toBe("conteúdo da página 1");
  });
});

describe("AAD v2 · a AAD agora inclui a TABELA (docs/ENCRYPTION.md, item C)", () => {
  it("emite eutc2. e transplantar ciphertext entre TABELAS falha (mesmo id, mesma DEK)", async () => {
    const user = await h.createUser("AadV2");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const rowId = "id-compartilhado-entre-tabelas";

    // uma linha de agenda_events e uma de note_pages com o MESMO id — exatamente o cenário que o
    // formato v1 (AAD sem tabela) não distinguia, e que motivou esta mudança.
    const ct = await encryptField("segredo da agenda", dek!, "agenda_events", rowId, "title");
    expect(ct.startsWith("eutc2.")).toBe(true);

    // decifra certo com a tabela CERTA
    expect(await decryptField(ct, dek!, "agenda_events", rowId, "title")).toBe("segredo da agenda");
    // mas NÃO decifra como se fosse de note_pages (mesmo id, mesmo campo, mesma DEK) — é o buraco
    // que a mudança fecha: ciphertext transplantado entre tabelas nunca abre.
    await expect(decryptField(ct, dek!, "note_pages", rowId, "title")).rejects.toThrow();
  });

  it("eutc1. legado (sem tabela na AAD) ainda decifra — compatibilidade de leitura", async () => {
    const user = await h.createUser("Eutc1Legado");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const rowId = "linha-legada";
    // reconstrói à MÃO o formato v1 (AAD = "<rowId>:<campo>:1", sem tabela) — a única forma de
    // produzir esse formato hoje, já que encryptField só emite v2 (ninguém mais deveria ESCREVER
    // v1, mas o LEITOR precisa continuar abrindo o que já existe).
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aad = new TextEncoder().encode(`${rowId}:title:1`);
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: aad },
        dek!,
        new TextEncoder().encode("texto antigo"),
      ),
    );
    const toB64u = (b: Uint8Array) => {
      let s = "";
      for (const byte of b) s += String.fromCharCode(byte);
      return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    const legacyPayload = `eutc1.${toB64u(iv)}.${toB64u(ct)}`;

    // o `table` passado aqui é ignorado pro formato v1 (nunca fez parte da AAD antiga) — qualquer
    // valor decifra igual, é exatamente o que garante compatibilidade com dado pré-existente.
    expect(await decryptField(legacyPayload, dek!, "qualquer-tabela", rowId, "title")).toBe("texto antigo");
    expect(await decryptField(legacyPayload, dek!, "note_pages", rowId, "title")).toBe("texto antigo");
  });
});

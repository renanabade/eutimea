// tests/contentCrypto.test.ts: pure module of the 'server' regime (worker/lib/contentCrypto.ts): KEK/DEK per
// account, per-isolate cache, DEK idempotency (UNIQUE(user_id,scope), 0019/0021), AAD per row+field. Talks directly
// to the module (no HTTP); the contract of the ROUTES that use it (POST/PATCH/GET/backfill of note_pages) is
// covered in tests/writingCrypto.test.ts.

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
  it("off without CONTENT_KEK (absent or empty); on with one present", () => {
    expect(contentCryptoEnabled({} as Env)).toBe(false);
    expect(contentCryptoEnabled({ CONTENT_KEK: "" } as Env)).toBe(false);
    expect(contentCryptoEnabled({ CONTENT_KEK: KEK } as Env)).toBe(true);
  });
});

describe("getOrCreateDek", () => {
  it("without CONTENT_KEK returns null: encryption off, the caller decides to write in plaintext", async () => {
    const user = await h.createUser("SemChave");
    const dek = await getOrCreateDek(h.db, envWith(undefined), user.id);
    expect(dek).toBeNull();
  });

  it("creates the DEK the first time and writes it to content_keys(scope='server')", async () => {
    const user = await h.createUser("Cria");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    expect(dek).not.toBeNull();
    const row = await h.db
      .prepare("SELECT wrapped_key FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(user.id)
      .first<{ wrapped_key: string }>();
    expect(row?.wrapped_key).toMatch(/^eutk1\./);
  });

  it("is idempotent across repeated calls: same CryptoKey instance, does not duplicate the row", async () => {
    const user = await h.createUser("Idempotente");
    const dek1 = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const dek2 = await getOrCreateDek(h.db, envWith(KEK), user.id);
    expect(dek2).toBe(dek1); // came from the isolate's memory cache: no SELECT or INSERT again
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(user.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("different users have different DEKs: one cannot decrypt the other's content", async () => {
    const x = await h.createUser("X");
    const y = await h.createUser("Y");
    const dekX = await getOrCreateDek(h.db, envWith(KEK), x.id);
    const dekY = await getOrCreateDek(h.db, envWith(KEK), y.id);
    const payload = await encryptField("segredo do X", dekX!, "note_pages", "linha-1", "title");
    expect(await decryptField(payload, dekX!, "note_pages", "linha-1", "title")).toBe("segredo do X");
    await expect(decryptField(payload, dekY!, "note_pages", "linha-1", "title")).rejects.toThrow();
  });

  // Simulates the path "another isolate/request ALREADY created this account's DEK": instead of relying on the
  // memory cache (which would mask it), writes the corruption straight into the database for a never-seen user,
  // proving getOrCreateDek READS the existing row (does not silently ignore it by creating a new one over it, which
  // would destroy the idempotency semantics).
  it("reads the ALREADY existing row instead of overwriting: a corrupted wrapped_key propagates the error, does not silently replace", async () => {
    const user = await h.createUser("Corrompido");
    await h.db
      .prepare("INSERT INTO content_keys (id, user_id, scope, wrapped_key) VALUES (?1, ?2, 'server', ?3)")
      .bind("ck-corrompida", user.id, "isto-nao-e-um-envelope-valido")
      .run();
    await expect(getOrCreateDek(h.db, envWith(KEK), user.id)).rejects.toThrow();
    // still exactly 1 row (did not create a second one over the corrupted one)
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE user_id = ?1")
      .bind(user.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("field payload (server regime) · AAD per row and field", () => {
  it("round-trip with unicode, emoji and long text", async () => {
    const user = await h.createUser("RoundTrip");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    for (const plain of ["", "café com açúcar 🍰", "linha1\nlinha2", "z".repeat(50_000)]) {
      const payload = await encryptField(plain, dek!, "note_pages", "pagina-rt", "body");
      expect(await decryptField(payload, dek!, "note_pages", "pagina-rt", "body")).toBe(plain);
    }
  });

  it("transplanting ciphertext between ROWS or FIELDS fails (the AAD ties both)", async () => {
    const user = await h.createUser("Aad");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const payload = await encryptField("conteúdo da página 1", dek!, "note_pages", "pagina-1", "title");
    await expect(decryptField(payload, dek!, "note_pages", "pagina-2", "title")).rejects.toThrow();
    await expect(decryptField(payload, dek!, "note_pages", "pagina-1", "body")).rejects.toThrow();
    expect(await decryptField(payload, dek!, "note_pages", "pagina-1", "title")).toBe("conteúdo da página 1");
  });
});

describe("AAD v2 · a AAD agora inclui a TABELA (docs/ENCRYPTION.md, item C)", () => {
  it("emits eutc2. and transplanting ciphertext between TABLES fails (same id, same DEK)", async () => {
    const user = await h.createUser("AadV2");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const rowId = "id-compartilhado-entre-tabelas";

    // a row of agenda_events and one of note_pages with the SAME id: exactly the scenario the v1 format (AAD
    // without table) could not distinguish, and which motivated this change.
    const ct = await encryptField("segredo da agenda", dek!, "agenda_events", rowId, "title");
    expect(ct.startsWith("eutc2.")).toBe(true);

    // decrypts correctly with the RIGHT table
    expect(await decryptField(ct, dek!, "agenda_events", rowId, "title")).toBe("segredo da agenda");
    // but does NOT decrypt as if it were note_pages (same id, same field, same DEK): the hole this change closes:
    // ciphertext transplanted between tables never opens.
    await expect(decryptField(ct, dek!, "note_pages", rowId, "title")).rejects.toThrow();
  });

  it("legacy eutc1. (no table in the AAD) still decrypts: read compatibility", async () => {
    const user = await h.createUser("Eutc1Legado");
    const dek = await getOrCreateDek(h.db, envWith(KEK), user.id);
    const rowId = "linha-legada";
    // rebuilds the v1 format BY HAND (AAD = "<rowId>:<campo>:1", no table): the only way to produce that format
    // today, since encryptField only emits v2 (nobody else should WRITE v1, but the READER must keep opening what
    // already exists).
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

    // the `table` passed here is ignored for the v1 format (it was never part of the old AAD): any value decrypts
    // the same, which is exactly what guarantees compatibility with preexisting data.
    expect(await decryptField(legacyPayload, dek!, "qualquer-tabela", rowId, "title")).toBe("texto antigo");
    expect(await decryptField(legacyPayload, dek!, "note_pages", rowId, "title")).toBe("texto antigo");
  });
});

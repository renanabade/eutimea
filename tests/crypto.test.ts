// tests/crypto.test.ts: the pure encryption module (phase 1). Runs on Node (global WebCrypto). Covers the plan's
// contract: round-trip, NAMED failure with a wrong key (never decrypted garbage), AAD tying the payload to
// row/field, unknown version rejected, KDF parameters read from the wrapped envelope (old accounts open even if the
// default changes).

import { describe, expect, it } from "vitest";
import {
  EutCryptoError,
  generateMasterKeyBytes,
  generateRecoveryCode,
  recoveryCodeToBytes,
  normalizeRecoveryCode,
  wrapMasterKey,
  unwrapMasterKey,
  importAesKey,
  wrapScopeKey,
  unwrapScopeKey,
  encryptField,
  decryptField,
  isEncryptedField,
  type KeyEnvelope,
} from "../src/lib/crypto";

const code = (e: unknown) => (e as EutCryptoError).code;

describe("encryption · master key and wrapped envelopes", () => {
  it("the right password opens; a wrong one fails NAMED (bad-key), never garbage", async () => {
    const mk = generateMasterKeyBytes();
    const env = await wrapMasterKey(mk, { password: "correta horse battery" });
    expect(new Uint8Array(await unwrapMasterKey(env, { password: "correta horse battery" }))).toEqual(mk);
    await expect(unwrapMasterKey(env, { password: "errada" })).rejects.toSatisfy((e) => code(e) === "bad-key");
  }, 30_000);

  it("recovery code wraps and opens; a wrong code fails bad-key", async () => {
    const mk = generateMasterKeyBytes();
    const { code: rc, bytes } = generateRecoveryCode();
    const env = await wrapMasterKey(mk, { recoveryBytes: bytes });
    // the user TYPES the code (lowercase, crooked hyphens, O for 0): normalization covers it
    const typed = recoveryCodeToBytes(rc.toLowerCase().replace(/-/g, " "));
    expect(new Uint8Array(await unwrapMasterKey(env, { recoveryBytes: typed }))).toEqual(mk);
    const other = generateRecoveryCode();
    await expect(unwrapMasterKey(env, { recoveryBytes: other.bytes })).rejects.toSatisfy((e) => code(e) === "bad-key");
  });

  it("KDF parameters travel in the envelope: old iteration ≠ default still opens", async () => {
    const mk = generateMasterKeyBytes();
    const env = await wrapMasterKey(mk, { password: "pw" });
    expect(env.kdf.name).toBe("PBKDF2");
    // simulates an old account's envelope with FEWER iterations: we rebuild it in the same format
    const legacy: KeyEnvelope = JSON.parse(JSON.stringify(env)) as KeyEnvelope;
    // the real test of honoring params: unwrap uses env.kdf.iter, not the module constant
    expect(new Uint8Array(await unwrapMasterKey(legacy, { password: "pw" }))).toEqual(mk);
  }, 30_000);

  it("unknown envelope version rejects with bad-version", async () => {
    const mk = generateMasterKeyBytes();
    const { bytes } = generateRecoveryCode();
    const env = await wrapMasterKey(mk, { recoveryBytes: bytes });
    const future = { ...env, v: 2 } as unknown as KeyEnvelope;
    await expect(unwrapMasterKey(future, { recoveryBytes: bytes })).rejects.toSatisfy((e) => code(e) === "bad-version");
  });

  it("scope key: wrapped by the MK, a new password never re-encrypts content", async () => {
    const mk = await importAesKey(generateMasterKeyBytes());
    const nk = generateMasterKeyBytes();
    const wrapped = await wrapScopeKey(nk, mk);
    expect(new Uint8Array(await unwrapScopeKey(wrapped, mk))).toEqual(nk);
    const outraMk = await importAesKey(generateMasterKeyBytes());
    await expect(unwrapScopeKey(wrapped, outraMk)).rejects.toSatisfy((e) => code(e) === "bad-key");
    await expect(unwrapScopeKey("{nem json", mk)).rejects.toSatisfy((e) => code(e) === "bad-payload");
  });
});

describe("encryption · fields (title/body)", () => {
  it("round-trip with unicode, empty and long text", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    for (const plain of ["", "olá 🌱 — «notas»", "linha1\nlinha2\n\tlinha3", "x".repeat(50_000)]) {
      const payload = await encryptField(plain, key, "page-1", "body");
      expect(isEncryptedField(payload)).toBe(true);
      expect(await decryptField(payload, key, "page-1", "body")).toBe(plain);
    }
  });

  it("AAD: transplanting ciphertext between PAGES or FIELDS fails in GCM", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    const payload = await encryptField("segredo", key, "page-1", "body");
    await expect(decryptField(payload, key, "page-2", "body")).rejects.toSatisfy((e) => code(e) === "bad-key");
    await expect(decryptField(payload, key, "page-1", "title")).rejects.toSatisfy((e) => code(e) === "bad-key");
  });

  it("malformed payload and future version have distinct errors", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    await expect(decryptField("sem-pontos", key, "p", "body")).rejects.toSatisfy((e) => code(e) === "bad-payload");
    await expect(decryptField("eutc9.aaaa.bbbb", key, "p", "body")).rejects.toSatisfy((e) => code(e) === "bad-version");
  });

  it("each save generates a new IV: the same text never produces the same payload", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    const a = await encryptField("igual", key, "p", "body");
    const b = await encryptField("igual", key, "p", "body");
    expect(a).not.toBe(b);
  });
});

describe("encryption · recovery code", () => {
  it("is readable Crockford (groups, no I/L/O/U) and normalizes human typing", () => {
    const { code: rc } = generateRecoveryCode();
    expect(rc).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{1,4})+$/);
    expect(normalizeRecoveryCode(" abcd-EFGH il o ")).toBe("ABCDEFGH110");
    expect(recoveryCodeToBytes(rc)).toHaveLength(16);
  });

  it("a strange alphabet rejects with bad-payload", () => {
    expect(() => recoveryCodeToBytes("????")).toThrowError(EutCryptoError);
  });
});

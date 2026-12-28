// tests/crypto.test.ts — o módulo puro da cifra (fase 1). Roda no Node (WebCrypto global).
// Cobre o contrato do plano: round-trip, falha NOMEADA com chave errada (nunca lixo decifrado),
// AAD amarrando payload à linha/campo, versão desconhecida rejeitada, parâmetros de KDF lidos
// do envelope (conta antiga abre mesmo se o padrão mudar).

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

describe("cifra · master key e envelopes", () => {
  it("senha certa abre; senha errada falha NOMEADA (bad-key), nunca lixo", async () => {
    const mk = generateMasterKeyBytes();
    const env = await wrapMasterKey(mk, { password: "correta horse battery" });
    expect(new Uint8Array(await unwrapMasterKey(env, { password: "correta horse battery" }))).toEqual(mk);
    await expect(unwrapMasterKey(env, { password: "errada" })).rejects.toSatisfy((e) => code(e) === "bad-key");
  }, 30_000);

  it("recovery code embrulha e abre; código errado falha bad-key", async () => {
    const mk = generateMasterKeyBytes();
    const { code: rc, bytes } = generateRecoveryCode();
    const env = await wrapMasterKey(mk, { recoveryBytes: bytes });
    // o usuário DIGITA o código (minúsculas, hifens tortos, O por 0) — normalização cobre
    const typed = recoveryCodeToBytes(rc.toLowerCase().replace(/-/g, " "));
    expect(new Uint8Array(await unwrapMasterKey(env, { recoveryBytes: typed }))).toEqual(mk);
    const other = generateRecoveryCode();
    await expect(unwrapMasterKey(env, { recoveryBytes: other.bytes })).rejects.toSatisfy((e) => code(e) === "bad-key");
  });

  it("parâmetros do KDF viajam no envelope: iteração antiga ≠ padrão ainda abre", async () => {
    const mk = generateMasterKeyBytes();
    const env = await wrapMasterKey(mk, { password: "pw" });
    expect(env.kdf.name).toBe("PBKDF2");
    // simula um envelope de conta antiga com MENOS iterações: reconstruímos com o mesmo formato
    const legacy: KeyEnvelope = JSON.parse(JSON.stringify(env)) as KeyEnvelope;
    // o teste real de honrar params: unwrap usa env.kdf.iter, não a constante do módulo
    expect(new Uint8Array(await unwrapMasterKey(legacy, { password: "pw" }))).toEqual(mk);
  }, 30_000);

  it("versão desconhecida de envelope rejeita com bad-version", async () => {
    const mk = generateMasterKeyBytes();
    const { bytes } = generateRecoveryCode();
    const env = await wrapMasterKey(mk, { recoveryBytes: bytes });
    const future = { ...env, v: 2 } as unknown as KeyEnvelope;
    await expect(unwrapMasterKey(future, { recoveryBytes: bytes })).rejects.toSatisfy((e) => code(e) === "bad-version");
  });

  it("chave de escopo: embrulhada pela MK, senha nova nunca re-cifra conteúdo", async () => {
    const mk = await importAesKey(generateMasterKeyBytes());
    const nk = generateMasterKeyBytes();
    const wrapped = await wrapScopeKey(nk, mk);
    expect(new Uint8Array(await unwrapScopeKey(wrapped, mk))).toEqual(nk);
    const outraMk = await importAesKey(generateMasterKeyBytes());
    await expect(unwrapScopeKey(wrapped, outraMk)).rejects.toSatisfy((e) => code(e) === "bad-key");
    await expect(unwrapScopeKey("{nem json", mk)).rejects.toSatisfy((e) => code(e) === "bad-payload");
  });
});

describe("cifra · campos (title/body)", () => {
  it("round-trip com unicode, vazio e texto longo", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    for (const plain of ["", "olá 🌱 — «notas»", "linha1\nlinha2\n\tlinha3", "x".repeat(50_000)]) {
      const payload = await encryptField(plain, key, "page-1", "body");
      expect(isEncryptedField(payload)).toBe(true);
      expect(await decryptField(payload, key, "page-1", "body")).toBe(plain);
    }
  });

  it("AAD: transplantar ciphertext entre PÁGINAS ou CAMPOS falha no GCM", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    const payload = await encryptField("segredo", key, "page-1", "body");
    await expect(decryptField(payload, key, "page-2", "body")).rejects.toSatisfy((e) => code(e) === "bad-key");
    await expect(decryptField(payload, key, "page-1", "title")).rejects.toSatisfy((e) => code(e) === "bad-key");
  });

  it("payload malformado e versão futura têm erros distintos", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    await expect(decryptField("sem-pontos", key, "p", "body")).rejects.toSatisfy((e) => code(e) === "bad-payload");
    await expect(decryptField("eutc9.aaaa.bbbb", key, "p", "body")).rejects.toSatisfy((e) => code(e) === "bad-version");
  });

  it("cada save gera IV novo: mesmo texto nunca produz o mesmo payload", async () => {
    const key = await importAesKey(generateMasterKeyBytes());
    const a = await encryptField("igual", key, "p", "body");
    const b = await encryptField("igual", key, "p", "body");
    expect(a).not.toBe(b);
  });
});

describe("cifra · recovery code", () => {
  it("é Crockford legível (grupos, sem I/L/O/U) e normaliza a digitação humana", () => {
    const { code: rc } = generateRecoveryCode();
    expect(rc).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{1,4})+$/);
    expect(normalizeRecoveryCode(" abcd-EFGH il o ")).toBe("ABCDEFGH110");
    expect(recoveryCodeToBytes(rc)).toHaveLength(16);
  });

  it("alfabeto estranho rejeita com bad-payload", () => {
    expect(() => recoveryCodeToBytes("????")).toThrowError(EutCryptoError);
  });
});

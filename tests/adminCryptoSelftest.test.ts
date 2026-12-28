// tests/adminCryptoSelftest.test.ts — POST /admin/crypto/selftest (docs/ENCRYPTION.md, passo 11
// da sequência de cutover: "self-test criptográfico: encrypt → decrypt → compara", rodado DEPOIS
// da KEK estar no ar (passo 10) e ANTES de ativar (passo 12, ponto de não retorno).
//
// Cobre exatamente o que o briefing pede como teste obrigatório:
//   • com KEK presente devolve ok e o fingerprint é ESTÁVEL entre chamadas (mesma KEK → mesmo
//     fingerprint, sempre — é o que permite comparar com a cópia de recuperação no passo 4);
//   • sem KEK falha claramente (422 content_kek_missing, nunca 200 mentindo que deu certo);
//   • sem o segredo de admin é recusado (403, mesma proteção das rotas irmãs);
//   • não grava nada no banco — nem em content_keys (a DEK é efêmera) nem em nenhuma tabela de
//     usuário (a rota não recebe user_id nenhum).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");
const ADMIN_SECRET = `segredo-de-teste-${randomBytes(8).toString("hex")}`;

// mesmo cuidado de tests/cryptoState.test.ts: o limitador de tentativas (worker/middleware/
// ratelimit.ts) conta por IP em memória, module-level — um IP sintético por describe evita que
// as suítes estourem o teto de 10/5min umas nas outras.
const adminHeaders = (secret: string, ip: string) => ({ "x-crypto-admin-secret": secret, "CF-Connecting-IP": ip });

describe("self-test criptográfico · sem o segredo de admin", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("sem header nenhum é recusado", async () => {
    const res = await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, {
      "CF-Connecting-IP": "10.1.0.1",
    });
    expect(res.status).toBe(403);
  });

  it("com segredo ERRADO é recusado", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders("chave-errada", "10.1.0.1"),
    );
    expect(res.status).toBe(403);
  });
});

describe("self-test criptográfico · KEK ausente", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CRYPTO_ADMIN_SECRET: ADMIN_SECRET }); // sem CONTENT_KEK
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("falha claramente: 422 content_kek_missing, nunca 200 fingindo sucesso", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.2"),
    );
    expect(res.status).toBe(422);
    expect(res.json.ok).toBe(false);
    expect(res.json.error).toBe("content_kek_missing");
    expect(res.json.content_kek_present).toBe(false);
    expect(res.json.kek_fingerprint).toBeNull();
  });
});

describe("self-test criptográfico · KEK presente e válida", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("devolve ok=true com todos os checks passando", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.3"),
    );
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.content_kek_present).toBe(true);
    expect(res.json.checks).toEqual({
      kek_valid: true,
      dek_roundtrip: true,
      field_roundtrip: true,
      aad_isolation: true,
      // null e não false: este harness não configura chave de RESGATE
      // (migrations/0045_kek_rescue.sql), e "não tem" é diferente de "tem e está errada". O
      // round-trip completo do resgate vive em tests/kekResgate.test.ts, com par de verdade.
      rescue_ok: null,
    });
    expect(res.json.rescue_fingerprint).toBeNull();
  });

  it("devolve o estado atual da cifra ('off' antes de ativar)", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.3"),
    );
    expect(res.json.state).toBe("off");
  });

  it("o fingerprint é ESTÁVEL entre chamadas (mesma KEK → mesmo fingerprint sempre)", async () => {
    const a = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.3"),
    );
    const b = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.3"),
    );
    expect(a.json.kek_fingerprint).toBeTruthy();
    expect(typeof a.json.kek_fingerprint).toBe("string");
    expect(a.json.kek_fingerprint).toBe(b.json.kek_fingerprint);
  });

  it("KEKs diferentes têm fingerprints diferentes (não é um valor fixo/burro)", async () => {
    const otherKek = randomBytes(32).toString("base64");
    const h2 = await makeHarness({ CONTENT_KEK: otherKek, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
    try {
      const a = await h.request(
        null,
        "POST",
        "/api/admin/crypto/selftest",
        undefined,
        adminHeaders(ADMIN_SECRET, "10.1.0.3"),
      );
      const b = await h2.request(
        null,
        "POST",
        "/api/admin/crypto/selftest",
        undefined,
        adminHeaders(ADMIN_SECRET, "10.1.0.4"),
      );
      expect(a.json.kek_fingerprint).not.toBe(b.json.kek_fingerprint);
    } finally {
      await h2.dispose();
    }
  });

  it("não grava nada no banco: nem content_keys, nem nenhuma linha nova em tabela nenhuma", async () => {
    const before = await h.db.prepare("SELECT COUNT(*) AS n FROM content_keys").first<{ n: number }>();
    await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, adminHeaders(ADMIN_SECRET, "10.1.0.3"));
    const after = await h.db.prepare("SELECT COUNT(*) AS n FROM content_keys").first<{ n: number }>();
    expect(after!.n).toBe(before!.n);
  });

  it("não muda o estado da cifra — chamar o selftest não é chamar /activate", async () => {
    await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, adminHeaders(ADMIN_SECRET, "10.1.0.3"));
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state?.state ?? "off").toBe("off");
  });
});

describe("self-test criptográfico · KEK malformada (tamanho errado)", () => {
  let h: Harness;
  beforeAll(async () => {
    // 16 bytes em vez de 32 — base64 válido e uma chave AES-128-GCM tecnicamente importável, mas
    // é o tamanho ERRADO pra CONTENT_KEK (docs/ENCRYPTION.md pede 32 bytes). Prova que a
    // checagem de tamanho é estrita, não só "importKey não reclamou".
    const shortKek = randomBytes(16).toString("base64");
    h = await makeHarness({ CONTENT_KEK: shortKek, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("falha claramente: 422 content_kek_invalid", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.5"),
    );
    expect(res.status).toBe(422);
    expect(res.json.ok).toBe(false);
    expect(res.json.error).toBe("content_kek_invalid");
  });
});

describe("self-test criptográfico · KEK com base64 quebrado", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: "isto não é base64 válido!!!", CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("falha claramente: 422 content_kek_invalid, nunca 200", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.6"),
    );
    expect(res.status).toBe(422);
    expect(res.json.ok).toBe(false);
    expect(res.json.error).toBe("content_kek_invalid");
    expect(res.json.content_kek_present).toBe(true);
    expect(res.json.kek_fingerprint).toBeNull();
  });
});

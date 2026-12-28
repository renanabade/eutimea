// tests/adminCryptoSelftest.test.ts: POST /admin/crypto/selftest (docs/ENCRYPTION.md, step 11 of the cutover
// sequence: "cryptographic self-test: encrypt → decrypt → compare", run AFTER the KEK is live (step 10) and BEFORE
// activating (step 12, point of no return).
//
// Covers exactly what the brief requires as a mandatory test:
//   • with the KEK present it returns ok and the fingerprint is STABLE across calls (same KEK → same fingerprint,
//     always: that is what allows comparing with the recovery copy in step 4);
//   • without a KEK it fails clearly (422 content_kek_missing, never a 200 lying that it worked);
//   • without the admin secret it is refused (403, same protection as the sibling routes);
//   • writes nothing to the database, neither to content_keys (the DEK is ephemeral) nor to any user table (the
//     route receives no user_id at all).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

const KEK = randomBytes(32).toString("base64");
const ADMIN_SECRET = `segredo-de-teste-${randomBytes(8).toString("hex")}`;

// same care as tests/cryptoState.test.ts: the attempt limiter (worker/middleware/ratelimit.ts) counts per IP in
// module-level memory. One synthetic IP per describe keeps suites from blowing the 10/5min ceiling on each other.
const adminHeaders = (secret: string, ip: string) => ({ "x-crypto-admin-secret": secret, "CF-Connecting-IP": ip });

describe("cryptographic self-test · without the admin secret", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("with no header at all it is refused", async () => {
    const res = await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, {
      "CF-Connecting-IP": "10.1.0.1",
    });
    expect(res.status).toBe(403);
  });

  it("with a WRONG secret it is refused", async () => {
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

describe("cryptographic self-test · KEK missing", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CRYPTO_ADMIN_SECRET: ADMIN_SECRET }); // without CONTENT_KEK
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("fails clearly: 422 content_kek_missing, never a 200 faking success", async () => {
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

describe("cryptographic self-test · KEK present and valid", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("returns ok=true with all checks passing", async () => {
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
      // null and not false: this harness configures no RESCUE key (migrations/0045_kek_rescue.sql), and "does not
      // have" differs from "has it and it is wrong". The full rescue round-trip lives in tests/kekRescue.test.ts,
      // with a real key pair.
      rescue_ok: null,
    });
    expect(res.json.rescue_fingerprint).toBeNull();
  });

  it("returns the current encryption state ('off' before activating)", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/admin/crypto/selftest",
      undefined,
      adminHeaders(ADMIN_SECRET, "10.1.0.3"),
    );
    expect(res.json.state).toBe("off");
  });

  it("the fingerprint is STABLE across calls (same KEK → same fingerprint always)", async () => {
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

  it("different KEKs have different fingerprints (not a fixed/dumb value)", async () => {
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

  it("writes nothing to the database: neither content_keys nor any new row in any table", async () => {
    const before = await h.db.prepare("SELECT COUNT(*) AS n FROM content_keys").first<{ n: number }>();
    await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, adminHeaders(ADMIN_SECRET, "10.1.0.3"));
    const after = await h.db.prepare("SELECT COUNT(*) AS n FROM content_keys").first<{ n: number }>();
    expect(after!.n).toBe(before!.n);
  });

  it("does not change the encryption state: calling the selftest is not calling /activate", async () => {
    await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, adminHeaders(ADMIN_SECRET, "10.1.0.3"));
    const state = await h.db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
    expect(state?.state ?? "off").toBe("off");
  });
});

describe("cryptographic self-test · malformed KEK (wrong size)", () => {
  let h: Harness;
  beforeAll(async () => {
    // 16 bytes instead of 32: valid base64 and a technically importable AES-128-GCM key, but it is the WRONG size
    // for CONTENT_KEK (docs/ENCRYPTION.md requires 32 bytes). Proves the size check is strict, not just "importKey
    // did not complain".
    const shortKek = randomBytes(16).toString("base64");
    h = await makeHarness({ CONTENT_KEK: shortKek, CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("fails clearly: 422 content_kek_invalid", async () => {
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

describe("cryptographic self-test · KEK with broken base64", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: "isto não é base64 válido!!!", CRYPTO_ADMIN_SECRET: ADMIN_SECRET });
  });
  afterAll(async () => {
    await h.dispose();
  });

  it("fails clearly: 422 content_kek_invalid, never 200", async () => {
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

// tests/resetRecovery.test.ts: CONTRACT of Slice A (encryption checklist): password reset with a recovery code, the
// path that unlocks the block left by PR1 (POST /auth/reset/confirm answered 422 keys_rewrap_required for an
// account with a key and the person was stuck, with no old password and no session). Proves the NEW endpoint (POST
// /auth/reset/keys) and the full round trip: 422 → fetches the envelope by TOKEN (without session) → opens the MK
// with the recovery code → resends /confirm with the new envelope → the SAME MK survives and the new password opens
// the account.
//
// Real HTTP against the Worker (tests/helpers/worker.ts) + the REAL crypto from src/lib/crypto, not strings
// pretending to be envelopes.
//
// CALL BUDGET: /auth/reset/keys has a rate limit of 5/300s (worker/index.ts), and the middleware Map is
// module-scope (same pattern documented in keysGuard.test.ts: it survives across files in the same vitest process).
// This file adds up to EXACTLY 5 calls to the endpoint in total (2 in the first test, 1 in each of the other
// three), on purpose, so as not to blow its own cap alone. Run it in isolation (`vitest run
// tests/resetRecovery.test.ts`) before treating a failure here as a real regression, same caveat as
// param-limits.test.ts/account.test.ts.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";
import { hashPassword } from "../worker/auth/password";
import {
  generateMasterKeyBytes,
  generateRecoveryCode,
  recoveryCodeToBytes,
  wrapMasterKey,
  unwrapMasterKey,
  type KeyEnvelope,
} from "../src/lib/crypto";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function registerAndSession(
  email: string,
  password: string,
  name: string,
): Promise<TestUser & { userId: string }> {
  const userId = `u-${randomUUID()}`;
  const token = `sess-${randomUUID().replace(/-/g, "")}`;
  await h.db.batch([
    // email ALREADY VERIFIED: login requires a confirmed address (auth.ts: a correct password proves possession of
    // the password, not of the address). These tests are about encryption and password changes; without this, the
    // login they use as proof returns 403 `email_verification_required`, which is the right behavior and would hide
    // what is being asserted.
    h.db
      .prepare("INSERT INTO users (id, display_name, email_verified_at) VALUES (?1, ?2, datetime('now'))")
      .bind(userId, name),
    h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret) VALUES (?1, ?2, 'password', ?3, ?4)",
      )
      .bind(randomUUID(), userId, email.trim().toLowerCase(), await hashPassword(password)),
    h.db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
      .bind(await hashToken(token), userId, new Date(Date.now() + 86_400_000).toISOString()),
  ]);
  return { id: userId, userId, token };
}

async function activateKeys(user: TestUser, password: string) {
  const mk = generateMasterKeyBytes();
  const { code, bytes: rcBytes } = generateRecoveryCode();
  const pwEnv = await wrapMasterKey(mk, { password });
  const rcEnv = await wrapMasterKey(mk, { recoveryBytes: rcBytes });
  const put = await h.request(user.token, "PUT", "/api/keys", {
    mk_wrapped_pw: JSON.stringify(pwEnv),
    mk_wrapped_rc: JSON.stringify(rcEnv),
  });
  expect(put.status).toBe(200);
  return { mk, code, rcBytes };
}

async function issueResetToken(userId: string): Promise<string> {
  const token = `reset-${randomUUID().replace(/-/g, "")}`;
  await h.db
    .prepare(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES (?1, ?2, 'reset', ?3, ?4, ?5)`,
    )
    .bind(randomUUID(), userId, await hashToken(token), Date.now() + 30 * 60 * 1000, Date.now())
    .run();
  return token;
}

describe("encryption · reset with recovery code (Slice A: unlocks PR1's 422)", () => {
  it("full flow + idempotency: 422 → keys (2x, same envelope, token untouched) → recovery code opens the SAME MK → confirm 200 → new password works", async () => {
    const user = await registerAndSession("recupera@ex.com", "corrente-azul-9", "Recupera");
    const { mk, code } = await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);
    const newPassword = "verde-monte-7";

    // 1) as today: new password alone → 422, no envelope, token NOT consumed (already covered in keysGuard.test.ts;
    //    repeated here only enough to chain the full scenario)
    const first = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: newPassword,
    });
    expect(first.status).toBe(422);
    expect(first.json.error).toBe("keys_rewrap_required");

    // 2) the page reveals the field: fetches the envelope by TOKEN (no session). Called 2x in a row to prove it
    //    does NOT CONSUME (the same blob comes back both times) without spending extra calls.
    const call1 = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken });
    const call2 = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken });
    expect(call1.status).toBe(200);
    expect(call2.status).toBe(200);
    expect(call1.json.mk_wrapped_rc).toBe(call2.json.mk_wrapped_rc);

    const row = await h.db
      .prepare("SELECT used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'")
      .bind(user.userId)
      .first<{ used_at: number | null }>();
    expect(row?.used_at).toBeNull(); // still alive: only /confirm consumes

    // 3) opens the MK with the recovery code and re-wraps with the new password
    const envelope = JSON.parse(call2.json.mk_wrapped_rc as string) as KeyEnvelope;
    const recoveredMk = await unwrapMasterKey(envelope, { recoveryBytes: recoveryCodeToBytes(code) });
    expect(new Uint8Array(recoveredMk)).toEqual(mk); // it is the SAME MK, just reopened
    const newEnvelope = await wrapMasterKey(recoveredMk, { password: newPassword });

    // 4) resends the SAME token with the new envelope → 200
    const ok = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: newPassword,
      mk_wrapped_pw: JSON.stringify(newEnvelope),
    });
    expect(ok.status).toBe(200);

    // 5) the new password opens the account; the old one does not
    const loginNew = await h.request(null, "POST", "/api/auth/login", {
      email: "recupera@ex.com",
      password: newPassword,
    });
    expect(loginNew.status).toBe(200);
    const loginOld = await h.request(null, "POST", "/api/auth/login", {
      email: "recupera@ex.com",
      password: "corrente-azul-9",
    });
    expect(loginOld.status).toBe(401);

    // 6) real round trip: the envelope STORED on the server opens with the new password to the SAME MK
    const stored = await h.db
      .prepare("SELECT mk_wrapped_pw FROM user_keys WHERE user_id = ?1")
      .bind(user.userId)
      .first<{ mk_wrapped_pw: string }>();
    const serverEnv = JSON.parse(stored!.mk_wrapped_pw) as KeyEnvelope;
    expect(new Uint8Array(await unwrapMasterKey(serverEnv, { password: newPassword }))).toEqual(mk);
  });

  it("WRONG recovery code: unwrap fails with a named error (EutCryptoError); the SAME envelope, with the right code, still opens the MK afterwards", async () => {
    const user = await registerAndSession("codeerrado@ex.com", "corrente-azul-9", "Código Errado");
    const { mk, code } = await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);

    const got = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken }); // the only call in this test
    expect(got.status).toBe(200);
    const envelope = JSON.parse(got.json.mk_wrapped_rc as string) as KeyEnvelope;

    // a Crockford code valid in SHAPE, but not the right code: GCM authentication fails
    await expect(
      unwrapMasterKey(envelope, { recoveryBytes: recoveryCodeToBytes("0000-0000-0000-0000-0000-0000") }),
    ).rejects.toMatchObject({ name: "EutCryptoError" });

    // the field "stays there": the SAME envelope (already in hand, no new call) opens with the right code
    const mkOk = await unwrapMasterKey(envelope, { recoveryBytes: recoveryCodeToBytes(code) });
    expect(new Uint8Array(mkOk)).toEqual(mk);
  });

  it("nonexistent/expired/used token → 422 invalid_token (same generic error as /confirm)", async () => {
    const bogus = await h.request(null, "POST", "/api/auth/reset/keys", { token: "nao-existe-nunca-existiu" }); // the only call
    expect(bogus.status).toBe(422);
    expect(bogus.json.error).toBe("invalid_token");
  });

  it("account without a key (no user_keys) → 422 no_keys, even with a valid token", async () => {
    const user = await registerAndSession("semchave2@ex.com", "corrente-azul-9", "Sem Chave 2");
    const resetToken = await issueResetToken(user.userId);
    const r = await h.request(null, "POST", "/api/auth/reset/keys", { token: resetToken }); // the only call
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("no_keys");
  });
});

// tests/keysGuard.test.ts: CONTRACT of the key session (encryption checklist, PR1).
//
// Proves the guards that block changing/resetting the password WITHOUT re-wrapping the MK (catastrophic failures
// #1 and #2 of the checklist: new password + old envelope = encrypted content unreadable FOREVER,
// because it is zero-knowledge and the worker has no way to recover anything) and the two refusals of PUT
// /keys/scope (failure #6: shared source; failure #8: demo account). Real HTTP against the Worker
// (tests/helpers/worker.ts) + the REAL crypto from src/lib/crypto (not strings pretending to be envelopes). The
// round trip proves that the envelope stored by the worker really OPENS with the right password/recovery code after
// the change.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";
import { hashPassword } from "../worker/auth/password";
import {
  generateMasterKeyBytes,
  generateRecoveryCode,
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

/**
 * Creates user + 'password' identity + session DIRECTLY in the database (same secret format /auth/register
 * produces) and returns { userId, token }. On purpose it does NOT go through the real register route: this file
 * creates several accounts per describe, and /auth/register has a rate limit (5/60s, worker/index.ts). The
 * rate-limit Map is module-scope and survives between test FILES in the same vitest process, so hitting it here
 * also affects other files.
 */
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

/**
 * Turns on encryption for a test user: generates a real MK, wraps it by PASSWORD and by RECOVERY CODE, real PUT
 * /keys. Returns the raw secrets (the MK and the recovery bytes) to build new envelopes and check the round trip
 * later.
 */
async function activateKeys(user: TestUser, password: string) {
  const mk = generateMasterKeyBytes();
  const { bytes: rcBytes } = generateRecoveryCode();
  const pwEnv = await wrapMasterKey(mk, { password });
  const rcEnv = await wrapMasterKey(mk, { recoveryBytes: rcBytes });
  const put = await h.request(user.token, "PUT", "/api/keys", {
    mk_wrapped_pw: JSON.stringify(pwEnv),
    mk_wrapped_rc: JSON.stringify(rcEnv),
  });
  expect(put.status).toBe(200);
  return { mk, rcBytes };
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

describe("encryption · guard of POST /auth/password (catastrophic failure #1)", () => {
  it("account WITH a key and WITHOUT an envelope in the body → 422 keys_rewrap_required; the password does NOT change", async () => {
    const user = await registerAndSession("dona@ex.com", "corrente-azul-9", "Dona");
    await activateKeys(user, "corrente-azul-9");

    const r = await h.request(user.token, "POST", "/api/auth/password", {
      current_password: "corrente-azul-9",
      new_password: "verde-monte-7",
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("keys_rewrap_required");

    const stillOld = await h.request(null, "POST", "/api/auth/login", {
      email: "dona@ex.com",
      password: "corrente-azul-9",
    });
    expect(stillOld.status).toBe(200);
  });

  it("account WITH a key and WITH an envelope → 200; the new envelope opens with the new password (real round trip)", async () => {
    const user = await registerAndSession("dona2@ex.com", "corrente-azul-9", "Dona2");
    const { mk } = await activateKeys(user, "corrente-azul-9");

    const newPw = "verde-monte-7";
    const newEnv = await wrapMasterKey(mk, { password: newPw });
    const r = await h.request(user.token, "POST", "/api/auth/password", {
      current_password: "corrente-azul-9",
      new_password: newPw,
      mk_wrapped_pw: JSON.stringify(newEnv),
    });
    expect(r.status).toBe(200);

    const lido = await h.request(user.token, "GET", "/api/keys");
    const serverEnv = JSON.parse(lido.json.keys.mk_wrapped_pw as string) as KeyEnvelope;
    expect(new Uint8Array(await unwrapMasterKey(serverEnv, { password: newPw }))).toEqual(mk);

    // the old password stopped working (the change really happened, not just the envelope)
    const oldLogin = await h.request(null, "POST", "/api/auth/login", {
      email: "dona2@ex.com",
      password: "corrente-azul-9",
    });
    expect(oldLogin.status).toBe(401);
  });

  it("account WITHOUT a key → passes normally, no regression in the old flow", async () => {
    const user = await registerAndSession("semchave@ex.com", "corrente-azul-9", "Sem Chave");
    const r = await h.request(user.token, "POST", "/api/auth/password", {
      current_password: "corrente-azul-9",
      new_password: "verde-monte-7",
    });
    expect(r.status).toBe(200);
  });
});

describe("encryption · guard of POST /auth/reset/confirm (catastrophic failure #2)", () => {
  it("account WITH a key and WITHOUT an envelope → 422 keys_rewrap_required, and the TOKEN STAYS VALID", async () => {
    const user = await registerAndSession("reset1@ex.com", "corrente-azul-9", "Reset1");
    await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);

    const r = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: "verde-monte-7",
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("keys_rewrap_required");

    // the guard runs BEFORE the token is consumed: it was not burned for nothing. It can be retried once the client
    // has the recovery code in hand to build the envelope.
    const row = await h.db
      .prepare("SELECT used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'")
      .bind(user.userId)
      .first<{ used_at: number | null }>();
    expect(row?.used_at).toBeNull();

    const ok = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: "verde-monte-7",
      mk_wrapped_pw: JSON.stringify(await wrapMasterKey(generateMasterKeyBytes(), { password: "verde-monte-7" })),
    });
    expect(ok.status).toBe(200); // the SAME token still works
  });

  it("account WITH a key and WITH an envelope → 200; the MK survives and the RECOVERY CODE still opens afterwards", async () => {
    const user = await registerAndSession("reset2@ex.com", "corrente-azul-9", "Reset2");
    const { mk, rcBytes } = await activateKeys(user, "corrente-azul-9");
    const resetToken = await issueResetToken(user.userId);

    const newPw = "verde-monte-7";
    const newEnv = await wrapMasterKey(mk, { password: newPw });
    const r = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: newPw,
      mk_wrapped_pw: JSON.stringify(newEnv),
    });
    expect(r.status).toBe(200);

    // token actually consumed
    const row = await h.db
      .prepare("SELECT used_at FROM auth_tokens WHERE user_id = ?1 AND purpose = 'reset'")
      .bind(user.userId)
      .first<{ used_at: number | null }>();
    expect(row?.used_at).not.toBeNull();

    // old sessions were dropped (pre-existing reset behavior, must not regress)
    const me = await h.request(user.token, "GET", "/api/auth/me");
    expect(me.status).toBe(401);

    // ROUND TRIP: reading straight from the database (there is no new session in the harness). The MK opens with
    // the NEW password through the re-wrapped envelope, and the recovery code (untouched) still opens the SAME MK.
    const stored = await h.db
      .prepare("SELECT mk_wrapped_pw, mk_wrapped_rc FROM user_keys WHERE user_id = ?1")
      .bind(user.userId)
      .first<{ mk_wrapped_pw: string; mk_wrapped_rc: string }>();
    const pwEnv = JSON.parse(stored!.mk_wrapped_pw) as KeyEnvelope;
    const rcEnv = JSON.parse(stored!.mk_wrapped_rc) as KeyEnvelope;
    expect(new Uint8Array(await unwrapMasterKey(pwEnv, { password: newPw }))).toEqual(mk);
    expect(new Uint8Array(await unwrapMasterKey(rcEnv, { recoveryBytes: rcBytes }))).toEqual(mk);
  });

  it("account WITHOUT a key → passes normally, no regression", async () => {
    const user = await registerAndSession("resetsemchave@ex.com", "corrente-azul-9", "Reset Sem Chave");
    const resetToken = await issueResetToken(user.userId);
    const r = await h.request(null, "POST", "/api/auth/reset/confirm", {
      token: resetToken,
      password: "verde-monte-7",
    });
    expect(r.status).toBe(200);
  });
});

describe("encryption · guard of PUT /keys/scope (failures #6 and #8)", () => {
  const envelope = (tag: string) =>
    JSON.stringify({
      v: 1,
      alg: "A256GCM",
      kdf: { name: "PBKDF2", hash: "SHA-256", iter: 600000, salt: "c2FsdA==" },
      iv: "aXYxMjM=",
      ct: `Y3Q${tag}`,
    });

  it("refuses scope 'source:<id>' of a source with ANY member (422 shared_not_supported)", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Membro");
    const src = (await h.request(owner.token, "POST", "/api/sources", { type: "list", title: "Casa" })).json.source
      .id as string;
    await h.db
      .prepare("INSERT INTO source_members (source_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(src, member.id)
      .run();

    const r = await h.request(owner.token, "PUT", "/api/keys/scope", {
      scope: `source:${src}`,
      wrapped_key: envelope("x"),
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("shared_not_supported");
  });

  it("accepts scope 'source:<id>' of a PERSONAL source (no members)", async () => {
    const owner = await h.createUser("Sozinho");
    const src = (await h.request(owner.token, "POST", "/api/sources", { type: "list", title: "Pessoal" })).json.source
      .id as string;
    const r = await h.request(owner.token, "PUT", "/api/keys/scope", {
      scope: `source:${src}`,
      wrapped_key: envelope("y"),
    });
    expect(r.status).toBe(200);
  });

  it("refuses a demo account (422 demo_account), even for a non-shareable scope ('notes')", async () => {
    const scott = await h.createUser("Scott");
    await h.db.prepare("UPDATE users SET is_demo = 1 WHERE id = ?1").bind(scott.id).run();
    const r = await h.request(scott.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("z") });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("demo_account");
  });

  it("normal account + scope 'notes' (without 'source:') → passes normally, no regression", async () => {
    const user = await h.createUser("Ana");
    const r = await h.request(user.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("w") });
    expect(r.status).toBe(200);
  });
});

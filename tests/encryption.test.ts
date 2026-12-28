// tests/encryption.test.ts: CONTRACT of the key locker and the parallel columns (encryption at rest,
// migrations/0019). The worker stores wrapped envelopes that only the CLIENT opens. Real HTTP against the Worker
// over an ephemeral D1 (same repo migrations). They prove:
//   • an account without encryption answers 'off' with null envelopes (never 404);
//   • PUT is idempotent: re-wrapping overwrites, does not accumulate;
//   • §9: one account's keys NEVER show to another;
//   • turning encryption on without an envelope is refused (would lock the account with a key nobody has);
//   • the ciphertext goes NEXT TO the plaintext; the commit only empties the plaintext of rows that have
//     ciphertext.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { plainPairHash } from "../shared/plainHash";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

const envelope = (tag: string) =>
  JSON.stringify({
    v: 1,
    alg: "A256GCM",
    kdf: { name: "PBKDF2", hash: "SHA-256", iter: 600000, salt: "c2FsdA==" },
    iv: "aXYxMjM=",
    ct: `Y3Q${tag}`,
  });

async function putKeys(user: TestUser, tag = "A") {
  const r = await h.request(user.token, "PUT", "/api/keys", {
    mk_wrapped_pw: envelope(`pw${tag}`),
    mk_wrapped_rc: envelope(`rc${tag}`),
  });
  expect(r.status).toBe(200);
}

describe("encryption · key locker", () => {
  it("an account without encryption answers 'off' with null envelopes (not 404)", async () => {
    const user = await h.createUser("Ana");
    const r = await h.request(user.token, "GET", "/api/keys");
    expect(r.status).toBe(200);
    expect(r.json.keys.enc_state).toBe("off");
    expect(r.json.keys.mk_wrapped_pw).toBeNull();
    expect(r.json.scopes).toEqual({});
  });

  it("stores the envelope pair; re-wrapping OVERWRITES (idempotent)", async () => {
    const user = await h.createUser("Ana");
    await putKeys(user, "A");
    const first = await h.request(user.token, "GET", "/api/keys");
    expect(first.json.keys.mk_wrapped_pw).toContain("pwA");

    await putKeys(user, "B"); // password change → new envelope
    const second = await h.request(user.token, "GET", "/api/keys");
    expect(second.json.keys.mk_wrapped_pw).toContain("pwB");
    expect(second.json.keys.mk_wrapped_rc).toContain("rcB");
  });

  it("§9 · one account's key never shows in the other", async () => {
    const ana = await h.createUser("Ana");
    const beto = await h.createUser("Beto");
    await putKeys(ana, "ANA");

    const dele = await h.request(beto.token, "GET", "/api/keys");
    expect(dele.json.keys.mk_wrapped_pw).toBeNull();
    expect(dele.json.keys.enc_state).toBe("off");
  });

  it("turning encryption on WITHOUT an envelope is refused (422); with an envelope, the state advances", async () => {
    const user = await h.createUser("Ana");
    const semChave = await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" });
    expect(semChave.status).toBe(422);
    expect(semChave.json.error).toBe("no_keys");

    await putKeys(user);
    expect((await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" })).status).toBe(200);
    expect((await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "on" })).status).toBe(200);
    const lido = await h.request(user.token, "GET", "/api/keys");
    expect(lido.json.keys.enc_state).toBe("on");
  });

  // CHECKLIST_CIFRA failure #11: two simultaneous migrations (two tabs). The background guard for DATA is the hash
  // CAS in /writing/enc/commit (failure #10); this one locks the TRANSITION itself, on the server (not only in the
  // UI, which can lie): it advances only one step at a time, 'off'→'migrating'→'on', idempotent when staying put,
  // never skips a step or goes back.
  it("PUT /keys/state advances only one step at a time: refuses to skip 'migrating' ('off'→'on' directly) and refuses to go back ('on'→'migrating')", async () => {
    const user = await h.createUser("Transicao");
    await putKeys(user);

    const pulou = await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "on" });
    expect(pulou.status).toBe(422);
    expect(pulou.json.error).toBe("invalid_state_transition");

    expect((await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" })).status).toBe(200);
    expect((await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "on" })).status).toBe(200);

    const voltou = await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" });
    expect(voltou.status).toBe(422);
    expect(voltou.json.error).toBe("invalid_state_transition");

    const lido = await h.request(user.token, "GET", "/api/keys");
    expect(lido.json.keys.enc_state, "as tentativas recusadas não mudaram o estado gravado").toBe("on");
  });

  it("PUT /keys/state is idempotent on 'migrating'→'migrating' (two tabs calling at once do not disturb each other)", async () => {
    const user = await h.createUser("Idempotente");
    await putKeys(user);
    expect((await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" })).status).toBe(200);

    const segunda = await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" });
    expect(segunda.status).toBe(200);
    expect(segunda.json.enc_state).toBe("migrating");
  });

  it("scope key ('notes') is per account and idempotent", async () => {
    const user = await h.createUser("Ana");
    await putKeys(user);
    expect(
      (await h.request(user.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("nk1") })).status,
    ).toBe(200);
    expect(
      (await h.request(user.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("nk2") })).status,
    ).toBe(200);
    const lido = await h.request(user.token, "GET", "/api/keys");
    expect(Object.keys(lido.json.scopes)).toEqual(["notes"]); // overwrote, did not accumulate
    expect(lido.json.scopes.notes).toContain("nk2");
  });
});

describe("encryption · notes (parallel columns and commit)", () => {
  async function mkPage(user: TestUser, title: string, body: string): Promise<string> {
    const r = await h.request(user.token, "POST", "/api/writing", { kind: "page", title, body });
    expect(r.status).toBe(201);
    return r.json.page.id as string;
  }
  async function pageOf(user: TestUser, id: string) {
    const r = await h.request(user.token, "GET", "/api/writing");
    return (r.json.pages as any[]).find((p) => p.id === id);
  }

  it("the ciphertext goes NEXT TO the plaintext; the plaintext disappears only on commit", async () => {
    const user = await h.createUser("Ana");
    const id = await mkPage(user, "Plano do ano", "Menos coisas, com mais calma.");

    const patched = await h.request(user.token, "PATCH", `/api/writing/${id}`, {
      title_enc: "eutc1.aXY.Y3Q",
      body_enc: "eutc1.aXY2.Y3Qy",
    });
    expect(patched.status).toBe(200);

    const meio = await pageOf(user, id);
    expect(meio.title, "o claro sobrevive à cifra (rede de segurança)").toBe("Plano do ano");
    expect(meio.title_enc).toBe("eutc1.aXY.Y3Q");
    expect(meio.enc, "ainda não comitado").toBe(false);

    // CAS (failure #10): the commit requires the hash of the encrypted plaintext. Here "Plano do ano"/"Menos
    // coisas, com mais calma." is what is still stored, so it matches and commits.
    const hash = await plainPairHash("Plano do ano", "Menos coisas, com mais calma.");
    const commit = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id, plain_sha256: hash }],
    });
    expect(commit.status).toBe(200);
    expect(commit.json.committed).toBe(1);
    expect(commit.json.skipped_changed).toEqual([]);

    const depois = await pageOf(user, id);
    expect(depois.title, "o claro saiu do banco").toBe("");
    expect(depois.body).toBe("");
    expect(depois.title_enc).toBe("eutc1.aXY.Y3Q");
    expect(depois.enc).toBe(true);
  });

  it("the commit does not touch a row WITHOUT ciphertext (an interrupted migration loses nothing)", async () => {
    const user = await h.createUser("Ana");
    const cifrada = await mkPage(user, "Cifrada", "corpo 1");
    const intacta = await mkPage(user, "Ainda clara", "corpo 2");
    await h.request(user.token, "PATCH", `/api/writing/${cifrada}`, { title_enc: "eutc1.a.b", body_enc: "eutc1.c.d" });

    const hash = await plainPairHash("Cifrada", "corpo 1");
    const commit = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id: cifrada, plain_sha256: hash }],
    });
    expect(commit.json.committed).toBe(1);

    const viva = await pageOf(user, intacta);
    expect(viva.title).toBe("Ainda clara");
    expect(viva.body).toBe("corpo 2");
    expect(viva.enc).toBe(false);
  });

  it("§9 · cannot encrypt another account's note", async () => {
    const ana = await h.createUser("Ana");
    const beto = await h.createUser("Beto");
    const dela = await mkPage(ana, "Minha", "meu texto");

    const invasao = await h.request(beto.token, "PATCH", `/api/writing/${dela}`, { title_enc: "eutc1.x.y" });
    expect(invasao.status).toBe(404);

    const intacta = await pageOf(ana, dela);
    expect(intacta.title).toBe("Minha");
    expect(intacta.title_enc).toBeNull();
  });
});

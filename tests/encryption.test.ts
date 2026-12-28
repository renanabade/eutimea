// tests/encryption.test.ts — CONTRATO do guarda-volumes das chaves e das colunas paralelas
// (cifra em repouso, migrations/0019). O worker guarda envelopes que só o CLIENTE abre.
// HTTP de verdade contra o Worker sobre um D1 efêmero (mesmas migrations do repo). Provam:
//   • conta sem cifra responde 'off' com envelopes nulos (nunca 404);
//   • PUT é idempotente — re-embrulhar sobrescreve, não acumula;
//   • §9: as chaves de uma conta NUNCA aparecem para outra;
//   • ligar a cifra sem envelope é recusado (trancaria a conta com chave que ninguém tem);
//   • o cifrado entra AO LADO do claro; o commit só esvazia o claro de quem tem ciphertext.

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

describe("cifra · guarda-volumes das chaves", () => {
  it("conta sem cifra responde 'off' com envelopes nulos (não 404)", async () => {
    const user = await h.createUser("Ana");
    const r = await h.request(user.token, "GET", "/api/keys");
    expect(r.status).toBe(200);
    expect(r.json.keys.enc_state).toBe("off");
    expect(r.json.keys.mk_wrapped_pw).toBeNull();
    expect(r.json.scopes).toEqual({});
  });

  it("grava o par de envelopes; re-embrulhar SOBRESCREVE (idempotente)", async () => {
    const user = await h.createUser("Ana");
    await putKeys(user, "A");
    const first = await h.request(user.token, "GET", "/api/keys");
    expect(first.json.keys.mk_wrapped_pw).toContain("pwA");

    await putKeys(user, "B"); // troca de senha → novo envelope
    const second = await h.request(user.token, "GET", "/api/keys");
    expect(second.json.keys.mk_wrapped_pw).toContain("pwB");
    expect(second.json.keys.mk_wrapped_rc).toContain("rcB");
  });

  it("§9 · a chave de uma conta nunca aparece na outra", async () => {
    const ana = await h.createUser("Ana");
    const beto = await h.createUser("Beto");
    await putKeys(ana, "ANA");

    const dele = await h.request(beto.token, "GET", "/api/keys");
    expect(dele.json.keys.mk_wrapped_pw).toBeNull();
    expect(dele.json.keys.enc_state).toBe("off");
  });

  it("ligar a cifra SEM envelope é recusado (422); com envelope, o estado anda", async () => {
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

  // CHECKLIST_CIFRA falha #11 — duas migrações simultâneas (duas abas). A guarda de fundo pro DADO
  // é o CAS por hash em /writing/enc/commit (falha #10); esta aqui trava a TRANSIÇÃO em si, no
  // servidor (não só na UI, que pode mentir): só anda um passo por vez, 'off'→'migrating'→'on',
  // idempotente em ficar parada, nunca pula etapa nem volta.
  it("PUT /keys/state só anda um passo por vez: recusa pular 'migrating' ('off'→'on' direto) e recusa voltar ('on'→'migrating')", async () => {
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

  it("PUT /keys/state é idempotente em 'migrating'→'migrating' (duas abas chamando ao mesmo tempo não se atrapalham)", async () => {
    const user = await h.createUser("Idempotente");
    await putKeys(user);
    expect((await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" })).status).toBe(200);

    const segunda = await h.request(user.token, "PUT", "/api/keys/state", { enc_state: "migrating" });
    expect(segunda.status).toBe(200);
    expect(segunda.json.enc_state).toBe("migrating");
  });

  it("chave de escopo ('notes') é por conta e idempotente", async () => {
    const user = await h.createUser("Ana");
    await putKeys(user);
    expect(
      (await h.request(user.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("nk1") })).status,
    ).toBe(200);
    expect(
      (await h.request(user.token, "PUT", "/api/keys/scope", { scope: "notes", wrapped_key: envelope("nk2") })).status,
    ).toBe(200);
    const lido = await h.request(user.token, "GET", "/api/keys");
    expect(Object.keys(lido.json.scopes)).toEqual(["notes"]); // sobrescreveu, não acumulou
    expect(lido.json.scopes.notes).toContain("nk2");
  });
});

describe("cifra · notas (colunas paralelas e commit)", () => {
  async function mkPage(user: TestUser, title: string, body: string): Promise<string> {
    const r = await h.request(user.token, "POST", "/api/writing", { kind: "page", title, body });
    expect(r.status).toBe(201);
    return r.json.page.id as string;
  }
  async function pageOf(user: TestUser, id: string) {
    const r = await h.request(user.token, "GET", "/api/writing");
    return (r.json.pages as any[]).find((p) => p.id === id);
  }

  it("o cifrado entra AO LADO do claro; o claro só some no commit", async () => {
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

    // CAS (falha #10): o commit exige o hash do claro que foi cifrado — aqui "Plano do
    // ano"/"Menos coisas, com mais calma." é o que ainda está gravado, então bate e comita.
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

  it("commit não toca em linha SEM ciphertext (migração interrompida não perde nada)", async () => {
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

  it("§9 · não dá pra cifrar a nota de outra conta", async () => {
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

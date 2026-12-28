// tests/kekRescue.test.ts: the RESCUE key opens the content when the operational one disappears.
//
// This file is the reason the feature exists. A rescue nobody has tried to use is a file, not a rescue. That is
// exactly what happened with this project's backup (an .enc, made by hand, with no restore ever rehearsed). So the
// proof here is the WHOLE route, not the pieces:
//
//   generate the pair → account is born with TWO envelopes → writes encrypted content →
//   THE OPERATIONAL KEK DISAPPEARS → the vault's private key reopens the DEK →
//   re-wraps with a NEW KEK → the content is readable again
//
// The recovery step runs in plain Node, OUTSIDE the Worker, with the private key, which is how it would really
// happen on a bad day. If this test passes, there is a proven way back. If it is deleted or loosened, the safety
// net disappears without anyone noticing.

import { describe, it, expect } from "vitest";
import { webcrypto as nodeCrypto } from "node:crypto";
import { makeHarness } from "./helpers/worker";
import { __resetCryptoCachesForTests } from "../worker/lib/contentCrypto";
import { toB64u, fromB64u, fromB64 } from "../shared/fieldCrypto";

const b64 = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf as ArrayBuffer).toString("base64");

/**
 * Same calculation as scripts/generate-rescue-key.mjs and the worker's rescueFingerprint(). That all three agree is
 * part of what this test proves: a fingerprint diverging between generator, runtime and rescue procedure would be
 * an error discovered only at the moment of use.
 */
async function impressaoDigital(spkiB64: string): Promise<string> {
  const digest = await nodeCrypto.subtle.digest("SHA-256", Buffer.from(spkiB64, "base64"));
  return Buffer.from(digest).toString("hex").slice(0, 16);
}

/**
 * The operational wrapping, reproduced OUTSIDE the Worker: `eutk1.<iv>.<ct>`, AES-GCM. The recovery script will
 * need exactly this: after reopening the DEK with the private key, it seals it again with the new KEK. Reproducing
 * it here proves the format can be rebuilt from outside, which is the difference between a rescue and a promise.
 */
async function embrulhaComKek(dek: Uint8Array, kekB64: string): Promise<string> {
  const kek = await nodeCrypto.subtle.importKey("raw", fromB64(kekB64), { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = nodeCrypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await nodeCrypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, dek));
  return `eutk1.${toB64u(iv)}.${toB64u(ct)}`;
}

/** The rescue itself: opens the RSA-OAEP envelope with the vault's private key. */
async function abreComPrivada(envelope: string, privada: CryptoKey): Promise<Uint8Array> {
  const [prefixo, ct] = envelope.split(".");
  expect(prefixo, "formato do envelope de resgate mudou sem este teste saber").toBe("eutr1");
  return new Uint8Array(await nodeCrypto.subtle.decrypt({ name: "RSA-OAEP" }, privada, fromB64u(ct!)));
}

describe("rescue key · the operational KEK stops being the only way", () => {
  it("loses the KEK, recovers with the vault's private key, and the content is readable again", async () => {
    // ── o par de resgate, como o scripts/generate-rescue-key.mjs produziria ──
    const par = await nodeCrypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["encrypt", "decrypt"],
    );
    const spki = b64(await nodeCrypto.subtle.exportKey("spki", par.publicKey));
    const fp = await impressaoDigital(spki);

    const KEK_ANTIGA = b64(nodeCrypto.getRandomValues(new Uint8Array(32)));
    const KEK_NOVA = b64(nodeCrypto.getRandomValues(new Uint8Array(32)));
    const ADMIN = "segredo-resgate-teste";

    const h = await makeHarness({
      CONTENT_KEK: KEK_ANTIGA,
      CONTENT_KEK_RESCUE_PUB: spki,
      CONTENT_KEK_RESCUE_FP: fp,
      CRYPTO_ADMIN_SECRET: ADMIN,
    });

    try {
      const cabecalhoAdmin = { "x-crypto-admin-secret": ADMIN, "CF-Connecting-IP": "10.0.0.77" };

      // the selftest must approve the rescue BEFORE any account is born. It is the step that catches a public key
      // swapped by mistake, which would otherwise only fail on rescue day.
      const selftest = await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, cabecalhoAdmin);
      expect(
        selftest.status,
        `selftest reprovou o resgate: ${JSON.stringify(selftest.json?.error ?? selftest.json)}`,
      ).toBe(200);
      expect(selftest.json.checks.rescue_ok, "a pública de resgate tem que ser validada no selftest").toBe(true);
      expect(selftest.json.rescue_fingerprint).toBe(fp);

      expect((await h.request(null, "POST", "/api/admin/crypto/activate", undefined, cabecalhoAdmin)).status).toBe(200);

      // --- real content, encrypted with the old KEK ---
      const user = await h.createUser("Dona do cofre");
      const segredo = "consulta de terça, 14h — não contar pra ninguém 🔒";
      const pagina = await h.request(user.token, "POST", "/api/writing", {
        kind: "page",
        title: "Particular",
        body: segredo,
      });
      expect(pagina.status).toBe(201);

      const chave = await h.db
        .prepare(
          "SELECT wrapped_key, wrapped_key_rescue, rescue_fp, kek_version FROM content_keys WHERE user_id = ?1 AND scope = 'server'",
        )
        .bind(user.id)
        .first<{
          wrapped_key: string;
          wrapped_key_rescue: string | null;
          rescue_fp: string | null;
          kek_version: number;
        }>();
      expect(chave!.wrapped_key_rescue, "a conta nasceu com o SEGUNDO envelope").toBeTruthy();
      expect(chave!.rescue_fp, "e com a impressão digital de quem o fechou").toBe(fp);
      expect(chave!.kek_version).toBe(1);

      // --- THE BAD DAY: the operational KEK disappears. Fails closed, as designed. ---
      __resetCryptoCachesForTests();
      const semChave = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "GET", "/api/writing");
      expect(semChave.status, "sem a KEK, o app recusa — nunca devolve vazio").toBe(503);

      // --- THE RESCUE, in plain Node, outside the Worker, with the vault's private key ---
      const dekCrua = await abreComPrivada(chave!.wrapped_key_rescue!, par.privateKey);
      expect(dekCrua.length, "a DEK são 32 bytes, e o envelope devolveu exatamente ela").toBe(32);

      const reembrulhada = await embrulhaComKek(dekCrua, KEK_NOVA);
      await h.db
        .prepare("UPDATE content_keys SET wrapped_key = ?1, kek_version = 2 WHERE user_id = ?2 AND scope = 'server'")
        .bind(reembrulhada, user.id)
        .run();

      // --- and the content comes back, with an operational key that NEVER existed before the rescue ---
      __resetCryptoCachesForTests();
      const depois = await h.requestWithEnv({ CONTENT_KEK: KEK_NOVA }, user.token, "GET", "/api/writing");
      expect(depois.status).toBe(200);
      const lida = (depois.json.pages as any[]).find((p) => p.id === pagina.json.page.id);
      expect(lida.body, "o resgate devolveu o conteúdo, não um vazio educado").toBe(segredo);
      expect(lida.title).toBe("Particular");

      // and the old KEK, which was "lost", really no longer opens anything: the rescue changed the lock
      __resetCryptoCachesForTests();
      const comAntiga = await h.requestWithEnv({ CONTENT_KEK: KEK_ANTIGA }, user.token, "GET", "/api/writing");
      expect(comAntiga.status, "a chave velha não pode continuar valendo depois da troca").toBe(503);
    } finally {
      await h.dispose();
    }
  });

  // Old accounts were born before 0045 and have NULL wrapped_key_rescue. Without a backfill, the rescue would
  // protect only those who arrived later: half a safety net.
  //
  // The assertion that matters is NOT "the column stopped being null": it is the PRIVATE key opening what the
  // backfill sealed. A backfill that writes a wrong blob would leave the column filled, the panel saying 0 pending,
  // and the discovery would wait for rescue day.
  it("backfill seals the envelope of old DEKs, and the private key opens what it sealed", async () => {
    const par = await nodeCrypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["encrypt", "decrypt"],
    );
    const spki = b64(await nodeCrypto.subtle.exportKey("spki", par.publicKey));
    const fp = await impressaoDigital(spki);
    const KEK = b64(nodeCrypto.getRandomValues(new Uint8Array(32)));
    const ADMIN = "segredo-backfill-teste";

    const h = await makeHarness({
      CONTENT_KEK: KEK,
      CONTENT_KEK_RESCUE_PUB: spki,
      CONTENT_KEK_RESCUE_FP: fp,
      CRYPTO_ADMIN_SECRET: ADMIN,
    });
    try {
      const cabecalho = { "x-crypto-admin-secret": ADMIN, "CF-Connecting-IP": "10.0.0.79" };
      expect((await h.request(null, "POST", "/api/admin/crypto/activate", undefined, cabecalho)).status).toBe(200);

      const contas = [];
      for (const nome of ["Antiga A", "Antiga B", "Antiga C"]) {
        const u = await h.createUser(nome);
        await h.request(u.token, "POST", "/api/writing", { kind: "page", title: nome, body: `conteúdo de ${nome}` });
        contas.push(u);
      }

      // simulates the pre-0045 state: the DEK exists, the rescue envelope does not
      await h.db.prepare("UPDATE content_keys SET wrapped_key_rescue = NULL, rescue_fp = NULL").run();
      const antes = await h.db
        .prepare("SELECT COUNT(*) AS n FROM content_keys WHERE wrapped_key_rescue IS NULL")
        .first<{ n: number }>();
      expect(antes!.n).toBe(3);

      const backfill = await h.request(null, "POST", "/api/admin/crypto/rescue-backfill", undefined, cabecalho);
      expect(backfill.status).toBe(200);
      expect(backfill.json.processed).toBe(3);
      expect(backfill.json.remaining, "repetir até remaining zerar — aqui zera de primeira").toBe(0);
      expect(backfill.json.unreadable, "nenhuma linha deveria ser ilegível neste cenário").toBe(0);
      expect(backfill.json.fingerprint).toBe(fp);

      // THE PROOF: each envelope the backfill sealed opens with the private key and returns the SAME DEK that the
      // operational KEK returns. Comparing the two is what separates "wrote something" from "wrote it right".
      const linhas = (
        await h.db
          .prepare("SELECT user_id, wrapped_key, wrapped_key_rescue, rescue_fp FROM content_keys")
          .all<{ user_id: string; wrapped_key: string; wrapped_key_rescue: string; rescue_fp: string }>()
      ).results;
      expect(linhas).toHaveLength(3);

      const kekViva = await nodeCrypto.subtle.importKey("raw", fromB64(KEK), { name: "AES-GCM" }, false, ["decrypt"]);
      for (const linha of linhas) {
        expect(linha.rescue_fp).toBe(fp);
        const porResgate = await abreComPrivada(linha.wrapped_key_rescue, par.privateKey);

        const [, iv, ct] = linha.wrapped_key.split(".");
        const porKek = new Uint8Array(
          await nodeCrypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(iv!) }, kekViva, fromB64u(ct!)),
        );
        expect(
          Buffer.from(porResgate).equals(Buffer.from(porKek)),
          "os dois envelopes têm que guardar a MESMA DEK",
        ).toBe(true);
      }

      // running again does not redo work or break anything
      const denovo = await h.request(null, "POST", "/api/admin/crypto/rescue-backfill", undefined, cabecalho);
      expect(denovo.json.processed, "idempotente: nada pendente, nada a fazer").toBe(0);
      expect(denovo.json.remaining).toBe(0);
    } finally {
      await h.dispose();
    }
  });

  it("a rescue public key swapped by mistake is caught in the selftest, not on rescue day", async () => {
    const par = await nodeCrypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["encrypt", "decrypt"],
    );
    const spki = b64(await nodeCrypto.subtle.exportKey("spki", par.publicKey));
    const ADMIN = "segredo-resgate-torto";

    // the declared fingerprint is NOT that of the public key that is live: the easiest configuration mistake to
    // make (copied the public key of one pair and the fingerprint of another) and the most expensive to discover
    // late. Everything would keep encrypting beautifully, and the rescue would fail only when used.
    const h = await makeHarness({
      CONTENT_KEK: b64(nodeCrypto.getRandomValues(new Uint8Array(32))),
      CONTENT_KEK_RESCUE_PUB: spki,
      CONTENT_KEK_RESCUE_FP: "0000000000000000",
      CRYPTO_ADMIN_SECRET: ADMIN,
    });
    try {
      const res = await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, {
        "x-crypto-admin-secret": ADMIN,
        "CF-Connecting-IP": "10.0.0.78",
      });
      expect(res.json.ok).toBe(false);
      expect(res.json.checks.rescue_ok).toBe(false);
      expect(res.json.error).toBe("rescue_fingerprint_mismatch");
    } finally {
      await h.dispose();
    }
  });
});

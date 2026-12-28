// tests/kekResgate.test.ts — a chave de RESGATE abre o conteúdo quando a operacional some.
//
// Este arquivo é a razão de a feature existir. Um resgate que ninguém tentou usar é um arquivo,
// não um resgate — foi exatamente o que aconteceu com o backup deste projeto (um .enc, feito à mão,
// nenhum restore jamais ensaiado). Então a prova aqui é o percurso INTEIRO, não as peças:
//
//   gera o par → conta nasce com DOIS envelopes → escreve conteúdo cifrado →
//   A KEK OPERACIONAL SOME → a privada do cofre reabre a DEK →
//   re-embrulha com uma KEK NOVA → o conteúdo volta legível
//
// O passo de recuperação roda em Node puro, FORA do Worker, com a chave privada — que é como ele
// aconteceria de verdade num dia ruim. Se este teste passar, existe um caminho de volta provado.
// Se ele for apagado ou afrouxado, a rede de segurança some sem ninguém perceber.

import { describe, it, expect } from "vitest";
import { webcrypto as nodeCrypto } from "node:crypto";
import { makeHarness } from "./helpers/worker";
import { __resetCryptoCachesForTests } from "../worker/lib/contentCrypto";
import { toB64u, fromB64u, fromB64 } from "../shared/fieldCrypto";

const b64 = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf as ArrayBuffer).toString("base64");

/** Mesmo cálculo do scripts/gerar-chave-resgate.mjs e do rescueFingerprint() do worker. Que os três
 *  concordem é parte do que este teste prova: impressão digital divergente entre gerador, runtime e
 *  procedimento de resgate seria um erro descoberto só na hora de usar. */
async function impressaoDigital(spkiB64: string): Promise<string> {
  const digest = await nodeCrypto.subtle.digest("SHA-256", Buffer.from(spkiB64, "base64"));
  return Buffer.from(digest).toString("hex").slice(0, 16);
}

/** O embrulho operacional, reproduzido FORA do Worker — `eutk1.<iv>.<ct>`, AES-GCM.
 *  O script de recuperação vai precisar exatamente disto: depois de reabrir a DEK com a privada,
 *  ele fecha de novo com a KEK nova. Reproduzir aqui prova que o formato é reconstruível de fora,
 *  o que é a diferença entre um resgate e uma promessa. */
async function embrulhaComKek(dek: Uint8Array, kekB64: string): Promise<string> {
  const kek = await nodeCrypto.subtle.importKey("raw", fromB64(kekB64), { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = nodeCrypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await nodeCrypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, dek));
  return `eutk1.${toB64u(iv)}.${toB64u(ct)}`;
}

/** O resgate propriamente dito: abre o envelope RSA-OAEP com a privada do cofre. */
async function abreComPrivada(envelope: string, privada: CryptoKey): Promise<Uint8Array> {
  const [prefixo, ct] = envelope.split(".");
  expect(prefixo, "formato do envelope de resgate mudou sem este teste saber").toBe("eutr1");
  return new Uint8Array(await nodeCrypto.subtle.decrypt({ name: "RSA-OAEP" }, privada, fromB64u(ct!)));
}

describe("chave de resgate · a KEK operacional deixa de ser o único caminho", () => {
  it("perde a KEK, recupera com a privada do cofre, e o conteúdo volta legível", async () => {
    // ── o par de resgate, como o scripts/gerar-chave-resgate.mjs produziria ──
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

      // o selftest precisa aprovar o resgate ANTES de qualquer conta nascer — é o passo que pega
      // uma pública trocada por engano, que de outra forma só falharia no dia do resgate.
      const selftest = await h.request(null, "POST", "/api/admin/crypto/selftest", undefined, cabecalhoAdmin);
      expect(
        selftest.status,
        `selftest reprovou o resgate: ${JSON.stringify(selftest.json?.error ?? selftest.json)}`,
      ).toBe(200);
      expect(selftest.json.checks.rescue_ok, "a pública de resgate tem que ser validada no selftest").toBe(true);
      expect(selftest.json.rescue_fingerprint).toBe(fp);

      expect((await h.request(null, "POST", "/api/admin/crypto/activate", undefined, cabecalhoAdmin)).status).toBe(200);

      // ── conteúdo de verdade, cifrado com a KEK antiga ──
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

      // ── O DIA RUIM: a KEK operacional some. Falha fechada, como projetado. ──
      __resetCryptoCachesForTests();
      const semChave = await h.requestWithEnv({ CONTENT_KEK: undefined }, user.token, "GET", "/api/writing");
      expect(semChave.status, "sem a KEK, o app recusa — nunca devolve vazio").toBe(503);

      // ── O RESGATE, em Node puro, fora do Worker, com a privada do cofre ──
      const dekCrua = await abreComPrivada(chave!.wrapped_key_rescue!, par.privateKey);
      expect(dekCrua.length, "a DEK são 32 bytes, e o envelope devolveu exatamente ela").toBe(32);

      const reembrulhada = await embrulhaComKek(dekCrua, KEK_NOVA);
      await h.db
        .prepare("UPDATE content_keys SET wrapped_key = ?1, kek_version = 2 WHERE user_id = ?2 AND scope = 'server'")
        .bind(reembrulhada, user.id)
        .run();

      // ── e o conteúdo volta, com uma chave operacional que NUNCA existiu antes do resgate ──
      __resetCryptoCachesForTests();
      const depois = await h.requestWithEnv({ CONTENT_KEK: KEK_NOVA }, user.token, "GET", "/api/writing");
      expect(depois.status).toBe(200);
      const lida = (depois.json.pages as any[]).find((p) => p.id === pagina.json.page.id);
      expect(lida.body, "o resgate devolveu o conteúdo, não um vazio educado").toBe(segredo);
      expect(lida.title).toBe("Particular");

      // e a KEK antiga, que "se perdeu", de fato não abre mais nada — o resgate trocou a fechadura
      __resetCryptoCachesForTests();
      const comAntiga = await h.requestWithEnv({ CONTENT_KEK: KEK_ANTIGA }, user.token, "GET", "/api/writing");
      expect(comAntiga.status, "a chave velha não pode continuar valendo depois da troca").toBe(503);
    } finally {
      await h.dispose();
    }
  });

  // As contas antigas nasceram antes da 0045 e têm wrapped_key_rescue NULL. Sem
  // backfill, o resgate protegeria só quem chegasse depois — metade de uma rede de segurança.
  //
  // A asserção que importa NÃO é "a coluna deixou de ser nula": é a PRIVADA abrir o que o backfill
  // fechou. Um backfill que grava blob errado deixaria a coluna preenchida, o painel dizendo 0
  // pendentes, e a descoberta ficaria pro dia do resgate.
  it("backfill fecha o envelope das DEKs antigas, e a privada abre o que ele fechou", async () => {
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

      // simula o estado pré-0045: DEK existe, envelope de resgate não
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

      // A PROVA: cada envelope que o backfill fechou abre com a privada, e devolve a MESMA DEK que
      // a KEK operacional devolve. Comparar as duas é o que separa "gravou algo" de "gravou certo".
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

      // rodar de novo não refaz trabalho nem estraga nada
      const denovo = await h.request(null, "POST", "/api/admin/crypto/rescue-backfill", undefined, cabecalho);
      expect(denovo.json.processed, "idempotente: nada pendente, nada a fazer").toBe(0);
      expect(denovo.json.remaining).toBe(0);
    } finally {
      await h.dispose();
    }
  });

  it("pública de resgate trocada por engano é pega no selftest, não no dia do resgate", async () => {
    const par = await nodeCrypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["encrypt", "decrypt"],
    );
    const spki = b64(await nodeCrypto.subtle.exportKey("spki", par.publicKey));
    const ADMIN = "segredo-resgate-torto";

    // a impressão digital declarada NÃO é a da pública que está no ar — o erro de configuração mais
    // fácil de cometer (copiou a pública de um par e a digital de outro) e o mais caro de descobrir
    // tarde: tudo continuaria cifrando lindamente, e o resgate falharia só quando fosse usado.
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

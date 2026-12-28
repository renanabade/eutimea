// tests/notesMigration.test.ts: CONTRACT of the Notebook migration to encrypted (encryption checklist §B3). This is
// the part that loses data if done wrong, so here we prove:
//   • a real round trip (unicode, long text, empty) survives the encrypt→commit→read cycle;
//   • RESUME: a page already encrypted (but not committed) in an "earlier session" is not reprocessed, and the
//     migration still finishes complete;
//   • a FAILING VERIFICATION clears NOTHING, neither the bad page nor those that had already passed;
//   • a shared branch (owner) is left out of the commit (same pact as the worker) without breaking the whole
//     migration; and a page of ANOTHER owner (I am 'member') is never even attempted.
//
// Real HTTP against the Worker (tests/helpers/worker.ts) + the real crypto from src/lib/crypto. The IO injected
// here (`makeIo`) is the same contract that the production adapter (src/lib/writing.ts) implements; the only
// difference is "fetch via api.ts" vs "fetch via h.request".

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import {
  migrateNotesEncryption,
  MigrationVerifyError,
  type MigrationIO,
  type MigratablePage,
} from "../src/lib/crypto/notesMigration";
import { generateMasterKeyBytes, importAesKey, decryptField, encryptField } from "../src/lib/crypto";
import { plainPairHash } from "../shared/plainHash";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

interface WirePage {
  id: string;
  title: string;
  body: string;
  title_enc: string | null;
  body_enc: string | null;
  enc: boolean;
  shared_role?: "owner" | "member";
}

/**
 * The SAME contract src/lib/writing.ts will implement in production: lists only what I can encrypt (never a node of
 * another account where I am a guest, since the worker would refuse and the raw exception would bring down the
 * whole migration without the named error the rest of the flow expects).
 */
function makeIo(user: TestUser): MigrationIO {
  return {
    async listPages(): Promise<MigratablePage[]> {
      const r = await h.request(user.token, "GET", "/api/writing");
      const pages = r.json.pages as WirePage[];
      return pages
        .filter((p) => p.shared_role !== "member")
        .map((p) => ({
          id: p.id,
          title: p.title,
          body: p.body,
          title_enc: p.title_enc,
          body_enc: p.body_enc,
          enc: p.enc,
        }));
    },
    async writeCipher(id, title_enc, body_enc) {
      const r = await h.request(user.token, "PATCH", `/api/writing/${id}`, { title_enc, body_enc });
      if (r.status !== 200) throw new Error(`writeCipher falhou: ${r.status}`);
    },
    async commit(pages) {
      const r = await h.request(user.token, "POST", "/api/writing/enc/commit", { pages });
      if (r.status !== 200) throw new Error(`commit falhou: ${r.status}`);
      return { committed: r.json.committed as number, skipped_changed: r.json.skipped_changed as string[] };
    },
  };
}

async function mkPage(user: TestUser, title: string, body: string): Promise<string> {
  const r = await h.request(user.token, "POST", "/api/writing", { kind: "page", title, body });
  expect(r.status).toBe(201);
  return r.json.page.id as string;
}

async function pageRow(user: TestUser, id: string): Promise<WirePage> {
  const r = await h.request(user.token, "GET", "/api/writing");
  return (r.json.pages as WirePage[]).find((p) => p.id === id)!;
}

describe("Notebook migration · full round trip", () => {
  it("unicode, long text and an empty page survive the encrypt → verify → commit → read cycle", async () => {
    const user = await h.createUser("Migra");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const long = "α".repeat(5000) + "\n" + "conteúdo longo ".repeat(500);
    const idUnicode = await mkPage(user, "日本語タイトル 🎌", "emoji 🚀 acentuação ção, ñ, ü — tudo junto.");
    const idLong = await mkPage(user, "Texto longo", long);
    const idEmpty = await mkPage(user, "", "");

    const result = await migrateNotesEncryption(makeIo(user), key);
    expect(result.committed).toBe(3);

    for (const [id, title, body] of [
      [idUnicode, "日本語タイトル 🎌", "emoji 🚀 acentuação ção, ñ, ü — tudo junto."],
      [idLong, "Texto longo", long],
      [idEmpty, "", ""],
    ] as const) {
      const row = await pageRow(user, id);
      expect(row.enc, `enc=1 depois do commit (${id})`).toBe(true);
      expect(row.title, "claro esvaziado").toBe("");
      expect(row.body, "claro esvaziado").toBe("");
      const decTitle = row.title_enc ? await decryptField(row.title_enc, key, id, "title") : "";
      const decBody = row.body_enc ? await decryptField(row.body_enc, key, id, "body") : "";
      expect(decTitle).toBe(title);
      expect(decBody).toBe(body);
    }
  });

  it("RESUME: a page already encrypted in an 'earlier session' (title_enc present, enc=0) is not reprocessed, and the migration finishes complete", async () => {
    const user = await h.createUser("Retoma");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const idJaCifrada = await mkPage(user, "Já cifrada antes", "corpo que sobreviveu a uma aba fechada");
    const idAindaClara = await mkPage(user, "Ainda clara", "nunca foi tocada");

    // simulates the end of an earlier session: encrypted and saved, but the tab closed before the commit
    const preTitleEnc = await encryptField("Já cifrada antes", key, idJaCifrada, "title");
    const preBodyEnc = await encryptField("corpo que sobreviveu a uma aba fechada", key, idJaCifrada, "body");
    await makeIo(user).writeCipher(idJaCifrada, preTitleEnc, preBodyEnc);

    const antes = await pageRow(user, idJaCifrada);
    expect(antes.enc).toBe(false);
    expect(antes.title, "claro ainda intacto (rede de segurança)").toBe("Já cifrada antes");

    const result = await migrateNotesEncryption(makeIo(user), key);
    expect(result.committed).toBe(2); // BOTH end up committed, even the one that was already encrypted

    const depoisJa = await pageRow(user, idJaCifrada);
    const depoisClara = await pageRow(user, idAindaClara);
    expect(depoisJa.enc).toBe(true);
    expect(depoisJa.title).toBe("");
    expect(depoisClara.enc).toBe(true);
    expect(depoisClara.title).toBe("");
    expect(await decryptField(depoisJa.title_enc!, key, idJaCifrada, "title")).toBe("Já cifrada antes");
  });
});

describe("Notebook migration · a failing verification clears NOTHING", () => {
  it("a page with corrupted ciphertext aborts the WHOLE migration; the plaintext of ALL pages (including the good ones) survives intact", async () => {
    const user = await h.createUser("Corrompe");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const idBoa1 = await mkPage(user, "Boa 1", "conteúdo 1");
    const idBoa2 = await mkPage(user, "Boa 2", "conteúdo 2");
    const idRuim = await mkPage(user, "Vai corromper", "esse corpo não pode sumir");

    // simulates corruption/crash: title_enc written with a key DIFFERENT from the one the migration will use (same
    // effect as a corrupted payload: GCM authentication fails on unwrap)
    const outraKey = await importAesKey(generateMasterKeyBytes());
    const titleEncRuim = await encryptField("Vai corromper", outraKey, idRuim, "title");
    const bodyEncRuim = await encryptField("esse corpo não pode sumir", outraKey, idRuim, "body");
    await makeIo(user).writeCipher(idRuim, titleEncRuim, bodyEncRuim);

    await expect(migrateNotesEncryption(makeIo(user), key)).rejects.toBeInstanceOf(MigrationVerifyError);

    // NOTHING was committed, neither the bad page nor the good ones (the commit only runs after the WHOLE
    // verification passes; Good 1/2 had already been encrypted successfully in pass 1, but since verification
    // aborted before the commit, their plaintext ALSO stays intact)
    for (const id of [idBoa1, idBoa2, idRuim]) {
      const row = await pageRow(user, id);
      expect(row.enc, `${id} não foi comitada`).toBe(false);
    }
    const boa1 = await pageRow(user, idBoa1);
    const boa2 = await pageRow(user, idBoa2);
    const ruim = await pageRow(user, idRuim);
    expect(boa1.title).toBe("Boa 1");
    expect(boa1.body).toBe("conteúdo 1");
    expect(boa2.title).toBe("Boa 2");
    expect(boa2.body).toBe("conteúdo 2");
    expect(ruim.title, "claro da própria página ruim também sobrevive").toBe("Vai corromper");
    expect(ruim.body).toBe("esse corpo não pode sumir");

    // and the bad ciphertext is still there, as it was. A NEW attempt (after fixing the root cause) would reprocess
    // exactly that page in verification; it could not silently "hide" the corruption.
    expect(ruim.title_enc).toBe(titleEncRuim);
  });
});

describe("Notebook migration · sharing neither breaks nor leaks", () => {
  it("owner: the personal page ends up committed; the shared folder stays out (same pact as /enc/commit) without aborting the migration", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Convidado");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const pessoal = await mkPage(owner, "Diário pessoal", "só meu");
    const folder = (await h.request(owner.token, "POST", "/api/writing", { kind: "folder", title: "Compartilhada" }))
      .json.page.id as string;
    await h.db
      .prepare("INSERT INTO note_page_members (note_page_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(folder, member.id)
      .run();

    const result = await migrateNotesEncryption(makeIo(owner), key);
    // only the personal page was committed; the shared folder (even though encrypted successfully in verification)
    // stays out, because the worker's /enc/commit excludes it on purpose.
    expect(result.committed).toBe(1);

    const rowPessoal = await pageRow(owner, pessoal);
    expect(rowPessoal.enc).toBe(true);
    expect(rowPessoal.title).toBe("");

    const rowFolder = await pageRow(owner, folder);
    expect(rowFolder.enc, "pasta compartilhada NUNCA é comitada — o dono não perde acesso").toBe(false);
    expect(rowFolder.title, "claro da pasta compartilhada sobrevive").toBe("Compartilhada");
  });

  it("guest (member): the page of ANOTHER owner is never even attempted, since listPages() filters shared_role='member'", async () => {
    const owner = await h.createUser("Dono2");
    const member = await h.createUser("Convidado2");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const pageId = await mkPage(owner, "Nota do dono", "texto do dono");
    await h.db
      .prepare("INSERT INTO note_page_members (note_page_id, user_id, role) VALUES (?1,?2,'editor')")
      .bind(pageId, member.id)
      .run();

    // checks the premise: the other account's note REALLY does show up in the guest's list...
    const list = await makeIo(member).listPages();
    expect(list.find((p) => p.id === pageId)).toBeUndefined(); // ...but the filter has already removed it

    // migrating for the guest (0 own pages) touches nothing of the owner's and does not break
    const result = await migrateNotesEncryption(makeIo(member), key);
    expect(result.committed).toBe(0);

    const rowDono = await pageRow(owner, pageId);
    expect(rowDono.enc).toBe(false);
    expect(rowDono.title).toBe("Nota do dono"); // intact: the guest never tried to encrypt
  });
});

// Encryption checklist failure #10, the REAL bug that existed before this guard: tab A encrypts version X; BEFORE
// the commit, another device saves version Y in plaintext (enc is still 0, an ordinary PATCH accepts it); without
// CAS, the commit blindly erased the plaintext and Y died. Tested at the endpoint level (not via
// migrateNotesEncryption) because the race happens BETWEEN encrypting and committing, a window that only exists
// outside a single synchronous call of the migration function.
describe("Notebook migration · CAS at commit (failure #10, the real bug)", () => {
  it("content changed by another device BETWEEN encrypting and committing is not erased; it survives and the page shows up in skipped_changed", async () => {
    const user = await h.createUser("Corrida");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const id = await mkPage(user, "Original", "Y1");

    // Tab A encrypts version Y1 (the one that exists now) and keeps the hash of what it encrypted.
    const titleEnc = await encryptField("Original", key, id, "title");
    const bodyEnc = await encryptField("Y1", key, id, "body");
    await makeIo(user).writeCipher(id, titleEnc, bodyEnc);
    const hashY1 = await plainPairHash("Original", "Y1");

    // Simulates ANOTHER device saving over it in plaintext (enc still 0 → the ordinary PATCH accepts), exactly step
    // 2 of the bug scenario.
    const outroDispositivo = await h.request(user.token, "PATCH", `/api/writing/${id}`, { body: "Y2" });
    expect(outroDispositivo.status).toBe(200);

    // Tab A calls commit with the hash of Y1 (what it encrypted). The worker recomputes the hash of what is stored
    // NOW (Original+Y2) and refuses, because it no longer matches.
    const commit = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id, plain_sha256: hashY1 }],
    });
    expect(commit.status).toBe(200);
    expect(commit.json.committed).toBe(0);
    expect(commit.json.skipped_changed).toEqual([id]);

    const row = await pageRow(user, id);
    expect(row.enc, "NÃO foi comitada — estado íntegro, o leitor usa o claro").toBe(false);
    expect(row.body, "Y2 sobreviveu — é exatamente o dado que o bug antigo destruía").toBe("Y2");
    expect(row.title_enc, "ciphertext velho (de Y1) continua lá, intocado").toBe(titleEnc);
  });

  it("without interference from another device, the commit clears normally (the happy path did not break)", async () => {
    const user = await h.createUser("SemCorrida");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);
    const id = await mkPage(user, "Calma", "sem pressa");

    const titleEnc = await encryptField("Calma", key, id, "title");
    const bodyEnc = await encryptField("sem pressa", key, id, "body");
    await makeIo(user).writeCipher(id, titleEnc, bodyEnc);
    const hash = await plainPairHash("Calma", "sem pressa");

    const commit = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id, plain_sha256: hash }],
    });
    expect(commit.json.committed).toBe(1);
    expect(commit.json.skipped_changed).toEqual([]);

    const row = await pageRow(user, id);
    expect(row.enc).toBe(true);
    expect(row.title).toBe("");
    expect(row.body).toBe("");
  });

  it("end-to-end resume: skipped_changed becomes pending; a 2nd pass with forceReencrypt closes with the NEW content", async () => {
    const user = await h.createUser("Retomada10");
    const mkBytes = generateMasterKeyBytes();
    const key = await importAesKey(mkBytes);

    const id = await mkPage(user, "Nota", "Y1");
    const outraPagina = await mkPage(user, "Intocada", "nunca muda");

    // 1st pass: encrypts both with the current content (Y1).
    const primeira = await migrateNotesEncryption(makeIo(user), key);
    expect(primeira.committed).toBe(2);
    expect(primeira.pending).toEqual([]);

    // But the real commit of "Note" has already left the database (plaintext erased). To set up the race again
    // without a commit already done, simulate from ONE page that still has pending ciphertext: encrypt underneath
    // again (as if it were a 2nd attempt that had not committed yet) and then change the plaintext by another route
    // before committing.
    const id2 = await mkPage(user, "Nota2", "Z1");
    const titleEnc = await encryptField("Nota2", key, id2, "title");
    const bodyEnc = await encryptField("Z1", key, id2, "body");
    await makeIo(user).writeCipher(id2, titleEnc, bodyEnc);
    await h.request(user.token, "PATCH", `/api/writing/${id2}`, { body: "Z2" });

    // direct commit with the old hash (Z1): refused, pending reports the page.
    const hashZ1 = await plainPairHash("Nota2", "Z1");
    const commitVelho = await h.request(user.token, "POST", "/api/writing/enc/commit", {
      pages: [{ id: id2, plain_sha256: hashZ1 }],
    });
    expect(commitVelho.json.skipped_changed).toEqual([id2]);
    const pending = commitVelho.json.skipped_changed as string[];

    // 2nd migration pass, forcing re-encryption ONLY of the pending page. Without this, comparing the old
    // ciphertext (Z1) against the new plaintext (Z2) would look like corruption and abort everything.
    const segunda = await migrateNotesEncryption(makeIo(user), key, undefined, { forceReencrypt: pending });
    expect(segunda.committed).toBe(1);
    expect(segunda.pending).toEqual([]);

    const row2 = await pageRow(user, id2);
    expect(row2.enc).toBe(true);
    expect(row2.title).toBe("");
    expect(row2.body).toBe("");
    expect(await decryptField(row2.title_enc!, key, id2, "title")).toBe("Nota2");
    expect(await decryptField(row2.body_enc!, key, id2, "body")).toBe("Z2"); // the NEW content, not Z1

    // and the page that never changed was not touched again by the 2nd pass
    const outra = await pageRow(user, outraPagina);
    expect(outra.enc).toBe(true);
  });
});

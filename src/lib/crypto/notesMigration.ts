// src/lib/crypto/notesMigration.ts: the Notebook's migration to encryption (CHECKLIST_CIFRA §B3): the ONLY part of
// this round where data is lost if done wrong. Strict order, resumable, verification runs BEFORE any cleanup, and a
// failure aborts without erasing anything.
//
// PURE module with INJECTED I/O (zero React/TanStack here): the tests (tests/notesMigration.test.ts) hit the real
// worker directly with real crypto, without DOM or network mocks: the production adapter (which actually calls
// /api/writing) lives in src/lib/writing.ts.

import { decryptField, encryptField } from "./envelope";
import { EutCryptoError } from "./bytes";
import { plainPairHash } from "@shared/plainHash";

export interface MigratablePage {
  id: string;
  title: string;
  body: string;
  title_enc: string | null;
  body_enc: string | null;
  enc: boolean;
}

/**
 * What the commit sends per page: the hash of the PLAINTEXT this tab encrypted (not the ciphertext itself: the
 * worker recomputes the hash of the plaintext stored now and compares).
 */
export interface CommitPage {
  id: string;
  plain_sha256: string;
}

export interface MigrationIO {
  /**
   * The user's tree, fresh from the server: ONLY the nodes they can encrypt (the implementation filters out shared
   * branches: the owner never loses access to what they shared, a member has nobody's key: same pact as /enc/commit
   * in the worker).
   */
  listPages(): Promise<MigratablePage[]>;
  /**
   * PATCH title_enc/body_enc of ONE page: NEVER touches plaintext title/body (they stay intact until the commit).
   */
  writeCipher(id: string, title_enc: string, body_enc: string): Promise<void>;
  /**
   * POST /writing/enc/commit: the call that erases the plaintext, but only row by row, under CAS (failure #10 of
   * CHECKLIST_CIFRA): sends the hash of the plaintext that was encrypted; the worker only clears those that still
   * match. `skipped_changed` returns those that did NOT match: changed underneath between encrypting and committing
   * (another device saved over it in plaintext), and they remain plaintext+encrypted, intact.
   */
  commit(pages: CommitPage[]): Promise<{ committed: number; skipped_changed: string[] }>;
}

export type MigrationProgress =
  | { phase: "encrypting"; done: number; total: number }
  | { phase: "verifying"; done: number; total: number }
  | { phase: "committing" };

/**
 * NAMED error: which page failed verification. The caller aborts (commits nothing): the account stays with
 * plaintext+encrypted coexisting (a recoverable state, the reader uses the plaintext via `enc=0`).
 */
export class MigrationVerifyError extends Error {
  constructor(
    public pageId: string,
    reason: string,
  ) {
    super(`verificação falhou na página ${pageId}: ${reason} — nada foi limpo`);
    this.name = "MigrationVerifyError";
  }
}

/**
 * Runs (or RESUMES) the Notebook migration. Steps, in the exact order of CHECKLIST_CIFRA §B3:
 *
 *  1) ENCRYPT: each page still without ciphertext saves title_enc/body_enc; plaintext title/body stay INTACT
 *     (safety net: if the tab closes here, whoever has not migrated anything yet keeps reading the plaintext, and
 *     the next call of this function RESUMES without repeating work: it only processes `!enc && title_enc ===
 *     null`). `opts.forceReencrypt` extends this set: they are ids that ALREADY have ciphertext, but of a plaintext
 *     that fell behind (they came back in `pending` from the return of a previous pass, failure #10): re-encrypting
 *     from scratch with the CURRENT plaintext is the only way out, because comparing the old ciphertext against the
 *     new plaintext would look like corruption (step 2).
 *
 *  2) VERIFY: re-fetches EVERYTHING from the server (does not trust local memory: it proves that what is STORED
 *     opens, not only what was computed now) and decrypts title+body of each row with uncommitted ciphertext,
 *     comparing with the original text BEFORE encrypting. Also covers rows from a PREVIOUS session that already had
 *     ciphertext but were never committed: exactly the resumption case. ONE failure (name or reason) aborts the
 *     WHOLE function without calling commit: no row is cleared.
 *
 *  3) COMMIT: only with 100% verified: ONE call to the server, with the hash of the plaintext each page had when
 *     encrypted, to erase the plaintext under CAS (failure #10: see CommitPage). A page that came back in
 *     `skipped_changed` does NOT count as migrated: `pending` in the return says exactly which: pass that same
 *     array back in `opts.forceReencrypt` in the next call to reprocess them (from step 1) with the new content,
 *     without touching those already closed.
 */
export async function migrateNotesEncryption(
  io: MigrationIO,
  key: CryptoKey,
  onProgress?: (p: MigrationProgress) => void,
  opts?: { forceReencrypt?: Iterable<string> },
): Promise<{ committed: number; pending: string[] }> {
  const forceSet = new Set(opts?.forceReencrypt ?? []);
  const pages = await io.listPages();
  const originals = new Map(pages.map((p) => [p.id, { title: p.title, body: p.body }]));

  const pending = pages.filter((p) => !p.enc && (p.title_enc === null || forceSet.has(p.id)));
  for (let i = 0; i < pending.length; i++) {
    const p = pending[i]!;
    const title_enc = await encryptField(p.title, key, p.id, "title");
    const body_enc = await encryptField(p.body, key, p.id, "body");
    await io.writeCipher(p.id, title_enc, body_enc);
    onProgress?.({ phase: "encrypting", done: i + 1, total: pending.length });
  }

  const fresh = await io.listPages();
  const toVerify = fresh.filter((p) => !p.enc && p.title_enc !== null);
  const toCommit: CommitPage[] = [];
  for (let i = 0; i < toVerify.length; i++) {
    const p = toVerify[i]!;
    const original = originals.get(p.id);
    // A page that only existed in a PREVIOUS session (did not come in this call's `pages` because it was encrypted
    // in a past attempt): no original to compare, decrypting without throwing already PROVES the right key;
    // proceeds without equality comparison.
    let title: string;
    let body: string;
    try {
      title = p.title_enc ? await decryptField(p.title_enc, key, p.id, "title") : "";
      body = p.body_enc ? await decryptField(p.body_enc, key, p.id, "body") : "";
    } catch (e) {
      throw e instanceof EutCryptoError ? new MigrationVerifyError(p.id, "não abriu com a chave") : e;
    }
    if (original && (title !== original.title || body !== original.body)) {
      throw new MigrationVerifyError(p.id, "texto decifrado não bate com o original");
    }
    // The hash is of the SAME text that was just decrypted (= what is encrypted): that is what the worker compares
    // against whatever is stored at the instant of commit (CAS, failure #10).
    toCommit.push({ id: p.id, plain_sha256: await plainPairHash(title, body) });
    onProgress?.({ phase: "verifying", done: i + 1, total: toVerify.length });
  }

  onProgress?.({ phase: "committing" });
  const result = await io.commit(toCommit);
  return { committed: result.committed, pending: result.skipped_changed };
}

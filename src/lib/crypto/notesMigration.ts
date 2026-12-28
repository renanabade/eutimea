// src/lib/crypto/notesMigration.ts — a migração do Caderno pro cifrado (CHECKLIST_CIFRA §B3):
// a ÚNICA parte desta rodada onde dado se perde se for feita errado. Ordem estrita, retomável, a
// verificação roda ANTES de qualquer limpeza, e uma falha aborta sem apagar nada.
//
// Módulo PURO com I/O INJETADO (zero React/TanStack aqui): os testes (tests/notesMigration.test.ts)
// batem direto no worker real com a cripto real, sem DOM nem mocks de rede — o adaptador de
// produção (que chama /api/writing de verdade) mora em src/lib/writing.ts.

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

/** O que o commit manda por página: o hash do CLARO que esta aba cifrou (não o ciphertext em
 *  si — o worker recalcula o hash do claro que está gravado agora e compara). */
export interface CommitPage {
  id: string;
  plain_sha256: string;
}

export interface MigrationIO {
  /** A árvore do usuário, fresca do servidor — SÓ os nós que ele pode cifrar (implementação
   *  filtra fora galho compartilhado: dono nunca perde acesso ao que dividiu, membro não tem a
   *  chave de ninguém — mesmo pacto do /enc/commit no worker). */
  listPages(): Promise<MigratablePage[]>;
  /** PATCH title_enc/body_enc de UMA página — NUNCA mexe em title/body claros (ficam intactos
   *  até o commit). */
  writeCipher(id: string, title_enc: string, body_enc: string): Promise<void>;
  /** POST /writing/enc/commit — a chamada que apaga o claro, mas só linha por linha, sob CAS
   *  (falha #10 do CHECKLIST_CIFRA): manda o hash do claro que foi cifrado; o worker só limpa
   *  quem ainda bater. `skipped_changed` volta com quem NÃO bateu — mudou embaixo entre cifrar e
   *  comitar (outro dispositivo salvou por cima em claro) — e continua claro+cifrado, íntegra. */
  commit(pages: CommitPage[]): Promise<{ committed: number; skipped_changed: string[] }>;
}

export type MigrationProgress =
  | { phase: "encrypting"; done: number; total: number }
  | { phase: "verifying"; done: number; total: number }
  | { phase: "committing" };

/** Erro NOMEADO: qual página falhou a verificação. Quem chama aborta (não comita nada) — a conta
 *  fica com claro+cifrado convivendo (estado recuperável, o leitor usa o claro via `enc=0`). */
export class MigrationVerifyError extends Error {
  constructor(
    public pageId: string,
    reason: string,
  ) {
    super(`verificação falhou na página ${pageId}: ${reason} — nada foi limpo`);
    this.name = "MigrationVerifyError";
  }
}

/** Roda (ou RETOMA) a migração do Caderno. Passos, na ordem exata do CHECKLIST_CIFRA §B3:
 *
 *  1) CIFRAR — cada página ainda sem ciphertext grava title_enc/body_enc; title/body claros
 *     ficam INTACTOS (rede de segurança: se a aba fechar aqui, quem não migrou nada ainda
 *     continua lendo o claro, e a próxima chamada desta função RETOMA sem repetir trabalho —
 *     só processa `!enc && title_enc === null`). `opts.forceReencrypt` estende esse conjunto: são
 *     ids que JÁ têm ciphertext, mas de um claro que ficou pra trás (voltaram em `pending` do
 *     retorno de uma passada anterior, falha #10) — recifrar do zero com o claro ATUAL é a única
 *     saída, porque comparar o ciphertext velho contra o claro novo pareceria corrupção (passo 2).
 *
 *  2) VERIFICAR — re-busca TUDO do servidor (não confia na memória local: prova que o que está
 *     GRAVADO abre, não só o que foi computado agora) e decifra título+corpo de cada linha com
 *     ciphertext ainda não comitada, comparando com o texto original ANTES de cifrar. Cobre
 *     também linhas de uma sessão ANTERIOR que já tinham ciphertext mas nunca foram comitadas —
 *     é exatamente o caso de retomada. UMA falha (nome ou motivo) aborta a função INTEIRA sem
 *     chamar commit — zero linha é limpa.
 *
 *  3) COMITAR — só com 100% verificado: UMA chamada ao servidor, com o hash do claro que cada
 *     página tinha quando foi cifrada, pra apagar o claro sob CAS (falha #10 — ver CommitPage).
 *     Página que voltou em `skipped_changed` NÃO conta como migrada: `pending` no retorno diz
 *     exatamente quais — passe esse mesmo array de volta em `opts.forceReencrypt` na próxima
 *     chamada pra reprocessá-las (do passo 1) com o conteúdo novo, sem tocar nas que já fecharam. */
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
    // Página que só existia numa sessão ANTERIOR (não veio no `pages` desta chamada porque foi
    // cifrada numa tentativa passada) — sem original pra comparar, decifrar sem lançar já PROVA a
    // chave certa; segue sem comparação de igualdade.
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
    // O hash vai do MESMO texto que acabou de decifrar (= o que está cifrado) — é contra isso que
    // o worker compara o que estiver gravado no instante do commit (CAS, falha #10).
    toCommit.push({ id: p.id, plain_sha256: await plainPairHash(title, body) });
    onProgress?.({ phase: "verifying", done: i + 1, total: toVerify.length });
  }

  onProgress?.({ phase: "committing" });
  const result = await io.commit(toCommit);
  return { committed: result.committed, pending: result.skipped_changed };
}

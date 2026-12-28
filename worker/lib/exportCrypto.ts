// worker/lib/exportCrypto.ts — decifra Classe C antes do export (GET /auth/export, LGPD).
//
// docs/ENCRYPTION.md promete "seus dados saem em JSON legível" na landing E na /privacy — com a
// cifra de conteúdo ligada (CONTENT_KEK), um `SELECT *` cru devolveria ciphertext ali dentro,
// quebrando essa promessa em silêncio (só apareceria no dia em que alguém abrisse o próprio
// export). Este módulo centraliza QUAIS tabelas/colunas são Classe C numa tabela de configuração
// — acrescentar uma tabela nova nas próximas fatias (source_items, sources, categories,
// scenarios) é UMA entrada aqui, nunca um novo if/else espalhado por worker/routes/auth.ts.

import type { Env } from "../env";
import { getOrCreateDek, decryptField } from "./contentCrypto";

interface FieldPair {
  /** coluna que carrega o texto claro (title, body, name, ...) */
  plain: string;
  /** coluna irmã que carrega o payload cifrado (title_enc, body_enc, name_enc, ...) */
  enc: string;
  /** nome do campo usado como AAD na hora de cifrar — só difere de `plain` quando a coluna real
   *  tem outro nome (categories.name/scenarios.name passam por encryptName, que por baixo é
   *  encryptTitle: worker/lib/sourceCrypto.ts sempre grava com AAD "title", nunca "name"). Sem
   *  isto o GCM rejeita o ciphertext (AAD errada = "bad-key"), mesmo com a DEK certa. Ausente =
   *  usa `plain` (caso comum: title/title_enc, body/body_enc). */
  aad?: string;
}

interface JsonMerge {
  /** coluna JSON onde o campo mora (ex.: 'payload_json') */
  column: string;
  /** chave dentro do JSON que foi cifrada (ex.: 'title') */
  field: string;
  /** coluna que carrega o payload cifrado desse campo */
  encColumn: string;
}

interface JsonMergeBlob {
  /** coluna JSON onde os campos moram (ex.: 'payload_json') */
  column: string;
  /** coluna que carrega o BLOCO cifrado — decifra pra um objeto com VÁRIAS chaves de uma vez
   *  (caso de source_items.payload_enc: worker/lib/sourceCrypto.ts splitItemPayload junta
   *  note/focus/author/module/body num único ciphertext, ao contrário do agenda_exceptions
   *  que cifra só UM campo (`title`) por vez — daí precisar de uma forma à parte de JsonMerge). */
  encColumn: string;
  /** nome do campo usado como AAD na hora de cifrar (worker/lib/sourceCrypto.ts usa "payload") */
  aadField: string;
}

export interface ContentTableConfig {
  /** Retained fields may keep their original table AAD; never infer it from the export key. */
  cryptoTable?: string;
  cryptoTableColumn?: string;
  /** pares coluna-clara/coluna-cifrada — caso comum (note_pages, agenda_events, sources.title,
   *  categories.name, scenarios.name). */
  fields?: FieldPair[];
  /** quando o campo cifrado NÃO tem coluna clara própria — o valor mora DENTRO de uma coluna
   *  JSON (ex.: agenda_exceptions.payload_json.title) — decifra e MESCLA de volta no JSON
   *  daquela coluna, em vez de escrever numa coluna solta que não existe. */
  jsonMerge?: JsonMerge[];
  /** variante de jsonMerge pra um blob com VÁRIAS chaves de texto de uma vez (source_items). */
  jsonMergeBlob?: JsonMergeBlob[];
  /** coluna 0/1 que diz se a linha tem ALGUMA cifra (vale pra fields, jsonMerge e jsonMergeBlob). */
  flagCol: string;
  /** coluna que diz o REGIME ('e2e' | 'server') por linha; ausente = a tabela só conhece o
   *  regime 'server' (nunca teve caminho e2e — caso da Agenda, docs/ENCRYPTION.md 0022). */
  modeCol?: string;
}

/** Tabela de configuração — CONTRATOS §Classe C. Único lugar que sabe "isto aqui é conteúdo do
 *  usuário, cifra sempre" pro propósito do export; adicionar uma tabela nova é só uma entrada. */
export const EXPORT_CONTENT_TABLES: Record<string, ContentTableConfig> = {
  reading_books: {
    fields: [{ plain: "title", enc: "title_enc" }],
    jsonMergeBlob: [{ column: "payload_json", encColumn: "payload_enc", aadField: "payload" }],
    flagCol: "enc",
    cryptoTableColumn: "crypto_table",
  },
  reading_shelves: {
    fields: [{ plain: "title", enc: "title_enc" }],
    flagCol: "enc",
    cryptoTableColumn: "crypto_table",
  },
  statistics_rhythm_item_names: {
    fields: [{ plain: "title", enc: "title_enc" }],
    flagCol: "enc",
    cryptoTable: "source_items",
  },
  assistant_runs: { fields: [{ plain: "checkpoint", enc: "checkpoint_enc" }], flagCol: "enc" },
  assistant_project_contexts: { fields: [{ plain: "content", enc: "content_enc" }], flagCol: "enc" },
  assistant_attachments: { fields: [{ plain: "content", enc: "content_enc" }], flagCol: "enc" },
  assistant_conversations: { fields: [{ plain: "title", enc: "title_enc" }], flagCol: "enc" },
  assistant_messages: {
    fields: [
      { plain: "content", enc: "content_enc" },
      { plain: "result_json", enc: "result_json_enc" },
    ],
    flagCol: "enc",
  },
  note_pages: {
    fields: [
      { plain: "title", enc: "title_enc" },
      { plain: "body", enc: "body_enc" },
    ],
    flagCol: "enc",
    modeCol: "enc_mode", // note_pages É o único caminho com regime e2e (0019/0021)
  },
  agenda_events: {
    fields: [
      { plain: "title", enc: "title_enc" },
      { plain: "location", enc: "location_enc" },
    ],
    flagCol: "enc",
  },
  agenda_exceptions: {
    // o título de "só este dia" mora dentro do payload_json — não há coluna `title` própria.
    jsonMerge: [
      { column: "payload_json", field: "title", encColumn: "title_enc" },
      { column: "payload_json", field: "location", encColumn: "location_enc" },
    ],
    flagCol: "enc",
  },
  // 0023 (docs/ENCRYPTION.md, fatia 4): sources.title, categories.name e scenarios.name são o
  // MESMO formato de campo simples (coluna clara + `<coluna>_enc` + flag `enc`). source_items é o
  // caso composto — title simples + payload com VÁRIAS chaves de texto num blob só.
  sources: {
    fields: [{ plain: "title", enc: "title_enc" }],
    flagCol: "enc",
  },
  source_items: {
    fields: [{ plain: "title", enc: "title_enc" }],
    jsonMergeBlob: [{ column: "payload_json", encColumn: "payload_enc", aadField: "payload" }],
    flagCol: "enc",
  },
  categories: {
    // aad: "title" — encryptName (worker/lib/sourceCrypto.ts) É encryptTitle por baixo; a AAD
    // gravada no ciphertext é sempre "title", nunca o nome real da coluna.
    fields: [{ plain: "name", enc: "name_enc", aad: "title" }],
    flagCol: "enc",
  },
  scenarios: {
    fields: [{ plain: "name", enc: "name_enc", aad: "title" }],
    flagCol: "enc",
  },
  // 0050 (Financeiro V1). Três campos num formato só, e SEM `aad` sobrescrito: finance.ts cifra
  // com `encryptField(v, dek, TABELA, id, campo)`, ou seja, a AAD é o nome real da coluna — ao
  // contrário de categories/scenarios, que passam por encryptName e gravam "title" sempre.
  // Errar isto não daria texto errado: daria falha de autenticação do GCM, e o export sairia com
  // ciphertext no lugar do nome do serviço.
  finance_subscriptions: {
    fields: [
      { plain: "name", enc: "name_enc" },
      { plain: "card_label", enc: "card_label_enc" },
      { plain: "note", enc: "note_enc" },
    ],
    flagCol: "enc",
  },
  // 0051 (Financeiro V3). Mesma regra das assinaturas: AAD = nome real da coluna. O livro com
  // nome vazio é o padrão, que a TELA nomeia no idioma da pessoa — no export ele sai vazio
  // mesmo, e é honesto: não há nome gravado pra entregar.
  finance_books: {
    fields: [{ plain: "name", enc: "name_enc" }],
    flagCol: "enc",
  },
  finance_accounts: {
    fields: [
      { plain: "name", enc: "name_enc" },
      { plain: "institution", enc: "institution_enc" },
    ],
    flagCol: "enc",
  },
  finance_transactions: {
    fields: [
      { plain: "party", enc: "party_enc" },
      { plain: "note", enc: "note_enc" },
    ],
    flagCol: "enc",
  },
};

/** Parse tolerante de uma coluna JSON — nunca derruba o export por uma linha com JSON malformado
 *  (mesma postura defensiva do `safeParse` de worker/routes/agenda.ts, duplicado aqui a propósito:
 *  este módulo não deve importar de dentro de routes/, senão criaria uma dependência ao contrário). */
function safeJsonParse(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Decifra em memória as linhas de UMA tabela pro export (LGPD, GET /auth/export).
 *
 *  - Tabela sem entrada em EXPORT_CONTENT_TABLES: passa as linhas adiante intactas (tabela fora
 *    da Classe C — ex.: categories antes de a fatia dela chegar).
 *  - Linha com `flagCol = 0`: nunca foi cifrada, sai igual ao SELECT *.
 *  - Linha `flagCol = 1` e regime 'e2e' (só note_pages tem esse caminho): o Worker NÃO TEM a
 *    chave — é o pacto do regime e2e, docs/ENCRYPTION.md — então o ciphertext sai como está, e
 *    a linha ganha `e2e_encrypted: true` pra isso ficar EXPLÍCITO no JSON (sem essa marca a
 *    pessoa abriria o export, veria title="" e não entenderia por quê).
 *  - Linha `flagCol = 1` e regime 'server': decifra com a DEK do PRÓPRIO usuário exportando (ele
 *    é sempre o dono — toda query de export já filtra por user_id, CONTRACTS §9) e apaga o
 *    `*_enc`/`encColumn` do resultado — não há razão pra expor ciphertext ao lado do claro que
 *    acabou de aparecer.
 */
export async function decryptRowsForExport(
  db: D1Database,
  env: Env,
  userId: string,
  table: string,
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const cfg = EXPORT_CONTENT_TABLES[table];
  if (!cfg || rows.length === 0) return rows;

  // lazy: só busca a DEK se alguma linha realmente precisar decifrar (contas sem cifra ligada,
  // ou cujas linhas desta tabela nunca foram cifradas, não pagam a volta de WebCrypto à toa).
  let dek: CryptoKey | null | undefined;
  const out: Record<string, unknown>[] = [];

  for (const row of rows) {
    if (row[cfg.flagCol] !== 1) {
      out.push(row);
      continue;
    }

    const mode = cfg.modeCol ? (row[cfg.modeCol] as string) : "server";
    if (mode === "e2e") {
      out.push({ ...row, e2e_encrypted: true });
      continue;
    }

    if (dek === undefined) dek = await getOrCreateDek(db, env, userId);
    if (!dek) {
      // CONTENT_KEK ausente no ambiente atual mas a linha já está com flag=1 (config incomum,
      // ex. segredo removido depois de ter cifrado) — não dá pra decifrar; não derruba o export.
      out.push(row);
      continue;
    }

    const copy: Record<string, unknown> = { ...row };
    const rowId = row.id as string;
    const cryptoTable =
      cfg.cryptoTableColumn && typeof row[cfg.cryptoTableColumn] === "string"
        ? (row[cfg.cryptoTableColumn] as string)
        : (cfg.cryptoTable ?? table);

    for (const f of cfg.fields ?? []) {
      const ct = row[f.enc] as string | null;
      if (ct) {
        copy[f.plain] = await decryptField(ct, dek, cryptoTable, rowId, f.aad ?? f.plain);
        copy[f.enc] = null;
      }
    }
    for (const jm of cfg.jsonMerge ?? []) {
      const ct = row[jm.encColumn] as string | null;
      if (ct) {
        const decrypted = await decryptField(ct, dek, table, rowId, jm.field);
        const parsed = safeJsonParse(row[jm.column]);
        parsed[jm.field] = decrypted;
        copy[jm.column] = JSON.stringify(parsed);
        copy[jm.encColumn] = null;
      }
    }
    for (const jb of cfg.jsonMergeBlob ?? []) {
      const ct = row[jb.encColumn] as string | null;
      if (ct) {
        // o blob decifrado é um OBJETO com várias chaves (note/focus/author/module/body) —
        // mescla todas de volta no JSON claro, de uma vez (diferente do jsonMerge, que é 1 chave).
        const decrypted = safeJsonParse(await decryptField(ct, dek, cryptoTable, rowId, jb.aadField));
        const parsed = safeJsonParse(row[jb.column]);
        copy[jb.column] = JSON.stringify({ ...parsed, ...decrypted });
        copy[jb.encColumn] = null;
      }
    }
    out.push(copy);
  }
  return out;
}

// worker/lib/exportCrypto.ts: decrypts Class C before the export (GET /auth/export, LGPD).
//
// docs/ENCRYPTION.md promises "your data comes out as readable JSON" on the landing page AND on /privacy. With
// content encryption on (CONTENT_KEK), a raw `SELECT *` would return ciphertext in there, silently breaking that
// promise (it would only surface the day someone opened their own export). This module centralizes WHICH
// tables/columns are Class C in a configuration table: adding a new table in the next slices (source_items,
// sources, categories, scenarios) is ONE entry here, never a new if/else scattered across worker/routes/auth.ts.

import type { Env } from "../env";
import { getOrCreateDek, decryptField } from "./contentCrypto";

interface FieldPair {
  /** column that holds the plaintext (title, body, name, ...) */
  plain: string;
  /** sibling column that holds the encrypted payload (title_enc, body_enc, name_enc, ...) */
  enc: string;
  /**
   * field name used as AAD when encrypting. It only differs from `plain` when the real column has another name
   * (categories.name/scenarios.name go through encryptName, which underneath is encryptTitle:
   * worker/lib/sourceCrypto.ts always writes with AAD "title", never "name"). Without this GCM rejects the
   * ciphertext (wrong AAD = "bad-key"), even with the right DEK. Absent = uses `plain` (the common case:
   * title/title_enc, body/body_enc).
   */
  aad?: string;
}

interface JsonMerge {
  /** JSON column where the field lives (e.g. 'payload_json') */
  column: string;
  /** key inside the JSON that was encrypted (e.g. 'title') */
  field: string;
  /** column that holds the encrypted payload of this field */
  encColumn: string;
}

interface JsonMergeBlob {
  /** JSON column where the fields live (e.g. 'payload_json') */
  column: string;
  /**
   * column that holds the encrypted BLOCK: decrypts into an object with SEVERAL keys at once (the case of
   * source_items.payload_enc: worker/lib/sourceCrypto.ts splitItemPayload joins note/focus/author/module/body into
   * a single ciphertext, unlike agenda_exceptions which encrypts only ONE field (`title`) at a time, hence the need
   * for a shape separate from JsonMerge).
   */
  encColumn: string;
  /** field name used as AAD when encrypting (worker/lib/sourceCrypto.ts uses "payload") */
  aadField: string;
}

export interface ContentTableConfig {
  /** Retained fields may keep their original table AAD; never infer it from the export key. */
  cryptoTable?: string;
  cryptoTableColumn?: string;
  /**
   * plaintext-column/encrypted-column pairs: the common case (note_pages, agenda_events, sources.title,
   * categories.name, scenarios.name).
   */
  fields?: FieldPair[];
  /**
   * when the encrypted field has NO plaintext column of its own and the value lives INSIDE a JSON column (e.g.
   * agenda_exceptions.payload_json.title): decrypts and MERGES it back into that column's JSON, instead of writing
   * to a loose column that does not exist.
   */
  jsonMerge?: JsonMerge[];
  /** variant of jsonMerge for a blob with SEVERAL text keys at once (source_items). */
  jsonMergeBlob?: JsonMergeBlob[];
  /** 0/1 column that says whether the row has ANY encryption (applies to fields, jsonMerge and jsonMergeBlob). */
  flagCol: string;
  /**
   * column that states the REGIME ('e2e' | 'server') per row; absent = the table only knows the 'server' regime
   * (never had an e2e path, the Calendar case, docs/ENCRYPTION.md 0022).
   */
  modeCol?: string;
}

/**
 * Configuration table (CONTRACTS, Class C). The only place that knows "this is user content, always encrypt" for
 * export purposes; adding a new table is just one entry.
 */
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
    modeCol: "enc_mode", // note_pages is the only path with the e2e regime (0019/0021)
  },
  agenda_events: {
    fields: [
      { plain: "title", enc: "title_enc" },
      { plain: "location", enc: "location_enc" },
    ],
    flagCol: "enc",
  },
  agenda_exceptions: {
    // the "just this day" title lives inside payload_json: there is no own `title` column.
    jsonMerge: [
      { column: "payload_json", field: "title", encColumn: "title_enc" },
      { column: "payload_json", field: "location", encColumn: "location_enc" },
    ],
    flagCol: "enc",
  },
  // 0023 (docs/ENCRYPTION.md, slice 4): sources.title, categories.name and scenarios.name have the SAME simple
  // field shape (plaintext column + `<column>_enc` + `enc` flag). source_items is the composite case: simple title
  // + payload with SEVERAL text keys in a single blob.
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
    // aad: "title": encryptName (worker/lib/sourceCrypto.ts) IS encryptTitle underneath; the AAD stored in the
    // ciphertext is always "title", never the real column name.
    fields: [{ plain: "name", enc: "name_enc", aad: "title" }],
    flagCol: "enc",
  },
  scenarios: {
    fields: [{ plain: "name", enc: "name_enc", aad: "title" }],
    flagCol: "enc",
  },
  // 0050 (Finance V1). Three fields in a single shape, and WITHOUT an overridden `aad`: finance.ts encrypts with
  // `encryptField(v, dek, TABLE, id, field)`, so the AAD is the real column name, unlike categories/scenarios,
  // which go through encryptName and always write "title". Getting this wrong would not yield wrong text: it would
  // cause a GCM authentication failure, and the export would come out with ciphertext in place of the service name.
  finance_subscriptions: {
    fields: [
      { plain: "name", enc: "name_enc" },
      { plain: "card_label", enc: "card_label_enc" },
      { plain: "note", enc: "note_enc" },
    ],
    flagCol: "enc",
  },
  // 0051 (Finance V3). Same rule as subscriptions: AAD = real column name. The book with an empty name is the
  // default one, which the SCREEN names in the person's language. In the export it comes out empty, and that is
  // honest: there is no stored name to deliver.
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

/**
 * Tolerant parse of a JSON column: never brings down the export because of a row with malformed JSON (same
 * defensive stance as `safeParse` in worker/routes/agenda.ts, duplicated here on purpose: this module must not
 * import from inside routes/, or it would create a reverse dependency).
 */
function safeJsonParse(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Decrypts in memory the rows of ONE table for the export (LGPD, GET /auth/export).
 *
 *  - Table with no entry in EXPORT_CONTENT_TABLES: passes rows through untouched (table outside Class C, e.g.
 *    categories before its slice arrives).
 *  - Row with `flagCol = 0`: never encrypted, comes out the same as SELECT *.
 *  - Row with `flagCol = 1` and 'e2e' regime (only note_pages has this path): the Worker DOES NOT HAVE the key
 *    (that is the pact of the e2e regime, docs/ENCRYPTION.md), so the ciphertext comes out as is, and the row gets
 *    `e2e_encrypted: true` to make it EXPLICIT in the JSON (without that mark the person would open the export, see
 *    title="" and not understand why).
 *  - Row with `flagCol = 1` and 'server' regime: decrypts with the DEK of the exporting user (who is always the
 *    owner: every export query already filters by user_id, CONTRACTS §9) and removes the `*_enc`/`encColumn` from
 *    the result, since there is no reason to expose ciphertext next to the plaintext that just appeared.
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

  // lazy: only fetches the DEK if some row actually needs decryption (accounts without encryption enabled, or whose
  // rows in this table were never encrypted, do not pay the WebCrypto round trip for nothing).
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
      // CONTENT_KEK absent in the current environment but the row already has flag=1 (unusual config, e.g. secret
      // removed after encrypting): cannot decrypt; does not bring down the export.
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
        // the decrypted blob is an OBJECT with several keys (note/focus/author/module/body): merges all of them
        // back into the plaintext JSON at once (unlike jsonMerge, which is 1 key).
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

// shared/fieldCrypto.ts: encrypted FIELD payload, AES-256-GCM. Two formats coexist:
//   • "eutc2.<ivB64u>.<ctB64u>" (CURRENT: every new write uses this): AAD =
//     "eutimea:<table>:<rowId>:<field>:v2". The AAD now binds the ciphertext to the TABLE, not only to
//     row+field. Reason (pre-production security review, docs/ENCRYPTION.md, item C): under the
//     SAME DEK of a user, an `agenda_events` row and a `note_pages` row with the SAME id
//     had identical AAD in the v1 format, and whoever writes to D1 chooses the ids, so ciphertext
//     could be transplanted from one table into another (GCM would accept it because the AAD matched).
//     Including the table closes that hole: decrypting as the WRONG table always fails.
//   • "eutc1.<ivB64u>.<ctB64u>" (LEGACY: READ only, never written again): AAD = "<rowId>:<field>:1",
//     without table. The reader still decrypts this format (it costs little and avoids breaking anything
//     that already exists in test/dev/production in this old format).
//
// Used in BOTH encryption regimes (docs/ENCRYPTION.md):
//   • e2e (src/lib/crypto/envelope.ts) : the CLIENT encrypts with its own master key (always
//     table="note_pages", the only use of the e2e regime).
//   • server (worker/lib/contentCrypto.ts) : the WORKER encrypts with the DEK per (user_id, scope); table is
//     the real table name (note_pages, agenda_events, agenda_exceptions, sources, source_items,
//     categories, scenarios).
// Pure module: only WebCrypto + base64, runs the same in browser, workerd and Node (vitest covers it with
// global webcrypto).

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

function toB64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return btoa(s);
}

function fromB64(s: string): Uint8Array {
  const raw = atob(s);
  const b = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) b[i] = raw.charCodeAt(i);
  return b;
}

// b64url (compact payloads in a TEXT column): no +/ and no padding
function toB64u(b: Uint8Array): string {
  return toB64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64u(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return fromB64(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

const utf8 = {
  enc: (s: string): Uint8Array => new TextEncoder().encode(s),
  dec: (b: Uint8Array): string => new TextDecoder().decode(b),
};

/**
 * NAMED error: the caller distinguishes "wrong key / wrong row" (bad-key) from a malformed payload
 *  or unknown version, never a generic catch hiding which one it was.
 */
export class FieldCryptoError extends Error {
  code: "bad-key" | "bad-payload" | "bad-version";
  constructor(code: "bad-key" | "bad-payload" | "bad-version", msg: string) {
    super(msg);
    this.name = "FieldCryptoError";
    this.code = code;
  }
}

const FIELD_PREFIX_V1 = "eutc1"; // legacy: read only
const FIELD_PREFIX_V2 = "eutc2"; // current: every new write

function fieldAadV1(rowId: string, field: string): Uint8Array {
  return utf8.enc(`${rowId}:${field}:1`);
}

function fieldAadV2(table: string, rowId: string, field: string): Uint8Array {
  return utf8.enc(`eutimea:${table}:${rowId}:${field}:v2`);
}

/**
 * Encrypts a field, ALWAYS in the v2 format (AAD with table). `table` is the real name of the table where
 *  the row lives (e.g. "note_pages", "agenda_events"): it must be the SAME name used in every future
 *  read of this row, otherwise GCM rejects it (wrong AAD = "bad-key", never a wrong decryption).
 */
export async function encryptField(
  plain: string,
  key: CryptoKey,
  table: string,
  rowId: string,
  field: string,
): Promise<string> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: fieldAadV2(table, rowId, field) as BufferSource },
      key,
      utf8.enc(plain) as BufferSource,
    ),
  );
  return `${FIELD_PREFIX_V2}.${toB64u(iv)}.${toB64u(ct)}`;
}

/**
 * Decrypts a field: accepts v2 (uses `table` in the AAD) and legacy v1 (ignores `table`, the old format
 *  never included it). `table` must be the same name passed to `encryptField` when encrypting.
 */
export async function decryptField(
  payload: string,
  key: CryptoKey,
  table: string,
  rowId: string,
  field: string,
): Promise<string> {
  const parts = payload.split(".");
  if (parts.length !== 3) throw new FieldCryptoError("bad-payload", "payload de campo malformado");
  const [prefix, ivB64, ctB64] = parts as [string, string, string];

  let aad: Uint8Array;
  if (prefix === FIELD_PREFIX_V2) aad = fieldAadV2(table, rowId, field);
  else if (prefix === FIELD_PREFIX_V1) aad = fieldAadV1(rowId, field);
  else throw new FieldCryptoError("bad-version", `payload ${prefix} desconhecido`);

  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64u(ivB64) as BufferSource, additionalData: aad as BufferSource },
      key,
      fromB64u(ctB64) as BufferSource,
    );
    return utf8.dec(new Uint8Array(pt));
  } catch (e) {
    if (e instanceof FieldCryptoError) throw e;
    throw new FieldCryptoError("bad-key", "não foi possível decifrar o campo");
  }
}

export function isEncryptedField(value: string): boolean {
  return value.startsWith(`${FIELD_PREFIX_V2}.`) || value.startsWith(`${FIELD_PREFIX_V1}.`);
}

// exported bytes/base64: worker/lib/contentCrypto.ts reuses them (wrapping the DEK with the KEK) instead
// of duplicating another b64u converter, the same "one implementation only" rule as the field payload.
export { randomBytes, toB64, fromB64, toB64u, fromB64u, utf8 };

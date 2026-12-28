// shared/fieldCrypto.ts — payload de CAMPO cifrado, AES-256-GCM. Dois formatos convivem:
//   • "eutc2.<ivB64u>.<ctB64u>" (ATUAL — toda escrita nova usa este): AAD =
//     "eutimea:<tabela>:<rowId>:<campo>:v2" — a AAD agora amarra o ciphertext à TABELA, não só à
//     linha+campo. Motivo (revisão de segurança pré-produção, docs/ENCRYPTION.md, item C): sob a
//     MESMA DEK de um usuário, uma linha de `agenda_events` e uma de `note_pages` com o MESMO id
//     tinham AAD idêntica no formato v1 — e quem escreve no D1 escolhe os ids, então dava pra
//     transplantar ciphertext de uma tabela pra outra (o GCM aceitaria, porque a AAD batia). Incluir
//     a tabela fecha esse buraco: decifrar como a tabela ERRADA sempre falha.
//   • "eutc1.<ivB64u>.<ctB64u>" (LEGADO — só LEITURA, nunca mais escrito): AAD = "<rowId>:<campo>:1",
//     sem tabela. O leitor continua decifrando esse formato (custa pouco, evita quebrar qualquer
//     coisa que já exista em teste/dev/produção com este formato antigo).
//
// Usado nos DOIS regimes de cifra (docs/ENCRYPTION.md):
//   • e2e    (src/lib/crypto/envelope.ts)   — o CLIENTE cifra com a própria master key (sempre
//     table="note_pages", único uso do regime e2e).
//   • server (worker/lib/contentCrypto.ts) — o WORKER cifra com a DEK por (user_id, scope); table é
//     o nome real da tabela (note_pages, agenda_events, agenda_exceptions, sources, source_items,
//     categories, scenarios).
// Módulo puro: só WebCrypto + base64, roda igual em browser, workerd e Node (vitest cobre com
// webcrypto global).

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

// b64url (payloads compactos em coluna TEXT): sem +/ nem padding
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

/** Erro NOMEADO: quem chama distingue "chave errada / linha errada" (bad-key) de payload
 *  malformado ou versão desconhecida — nunca um catch genérico escondendo qual foi. */
export class FieldCryptoError extends Error {
  code: "bad-key" | "bad-payload" | "bad-version";
  constructor(code: "bad-key" | "bad-payload" | "bad-version", msg: string) {
    super(msg);
    this.name = "FieldCryptoError";
    this.code = code;
  }
}

const FIELD_PREFIX_V1 = "eutc1"; // legado — só leitura
const FIELD_PREFIX_V2 = "eutc2"; // atual — toda escrita nova

function fieldAadV1(rowId: string, field: string): Uint8Array {
  return utf8.enc(`${rowId}:${field}:1`);
}

function fieldAadV2(table: string, rowId: string, field: string): Uint8Array {
  return utf8.enc(`eutimea:${table}:${rowId}:${field}:v2`);
}

/** Cifra um campo — SEMPRE no formato v2 (AAD com tabela). `table` é o nome real da tabela onde a
 *  linha mora (ex.: "note_pages", "agenda_events") — precisa ser o MESMO nome usado em toda leitura
 *  futura desta linha, senão o GCM rejeita (AAD errada = "bad-key", nunca decifra errado). */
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

/** Decifra um campo — aceita v2 (usa `table` na AAD) e v1 legado (ignora `table`, formato antigo
 *  nunca a incluiu). `table` deve ser o mesmo nome passado a `encryptField` na hora de cifrar. */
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

// bytes/base64 exportados: worker/lib/contentCrypto.ts reusa (embrulho da DEK pela KEK) em vez
// de duplicar mais um conversor b64u — mesma regra de "uma implementação só" do payload de campo.
export { randomBytes, toB64, fromB64, toB64u, fromB64u, utf8 };

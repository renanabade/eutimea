// shared/plainHash.ts: CAS (compare-and-swap) by plaintext hash, used by
// POST /writing/enc/commit (encryption checklist, failure mode #10).
//
// The bug it closes: tab A encrypts version X of a page; BEFORE committing, another
// device writes version Y in plaintext (enc is still 0, so the ordinary PATCH accepts it); tab A calls
// commit thinking it is still valid. Without a check, the UPDATE erases the plaintext and Y dies forever,
// leaving only the ciphertext of X. The defense: the worker only erases the plaintext if the hash of what is
// STORED now matches the hash of what was encrypted. If it changed, the row is left out (plaintext +
// ciphertext coexisting: a consistent state, the reader uses the plaintext because `enc` is still 0).
//
// Same formula on both sides (client encrypts and sends the hash; worker recomputes and compares):
// if they diverged, the commit would never match and the migration would stall forever.

/**
 * Canonical, unambiguous concatenation of title+body: prefixing each field with its own
 *  LENGTH avoids the ambiguity of plain concatenation ("ab"+"c" and "a"+"bc" must not collide).
 */
function canonicalPair(title: string, body: string): string {
  return `${title.length}:${title}:${body.length}:${body}`;
}

/**
 * SHA-256 in lowercase hex of the canonical pair. WebCrypto (`crypto.subtle`) exists in both the browser
 *  and the Workers runtime: zero Node dependency here.
 */
export async function plainPairHash(title: string, body: string): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalPair(title, body));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Hash format accepted by the schema (`shared/schemas.ts`): 32-byte hex = 64 chars. */
export const PLAIN_SHA256_HEX_LENGTH = 64;

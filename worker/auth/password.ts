// worker/auth/password.ts: password hash with PBKDF2 (Web Crypto, available in Workers). No native dependency
// (bcrypt does not run on workerd). Format stored in auth_identities.secret: `pbkdf2$<iters>$<saltB64>$<hashB64>`.

// PBKDF2-HMAC-SHA256. workerd (Cloudflare Workers) CAPS at 100k iterations: asking for more throws
// NotSupportedError at RUNTIME in production (local miniflare accepts 600k, which hid the bug: registration passed
// in dev and gave 500 on deploy). 100k is the platform CEILING for PBKDF2 (below OWASP's 600k; for more cost,
// switch KDF, NEVER raise this number, raising it breaks registration in production again). The cost is stored in
// each hash, so verify is per hash and passwords with a different cost still verify (needsRehash rehashes on the
// next login).
const ITERATIONS = 100_000;
const KEY_LEN = 32; // bytes
const HASH = "SHA-256";

// "Phantom" hash with the current cost. Running a verify against it when the email does not exist equalizes
// response time and does not leak account existence through latency (timing enumeration). Fixed random values: they
// never match any password.
export const DUMMY_SECRET = "pbkdf2$100000$05THsHw82xjkFQOQ1nbjjg==$2kMqr7rTV+tKg60Ky83gssuRRA6fRna4N1U8xDuk/Bo=";

function toB64(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}
function fromB64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: HASH }, key, KEY_LEN * 8);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${toB64(salt.buffer)}$${toB64(hash)}`;
}

/** ~Constant-time comparison for the derived hash. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  const salt = fromB64(parts[2]!);
  const expected = fromB64(parts[3]!);
  const actual = new Uint8Array(await derive(password, salt, iterations));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ expected[i]!;
  return diff === 0;
}

/** Outdated hash (invalid format or cost below the current one): rehash on login. */
export function needsRehash(stored: string): boolean {
  const parts = stored.split("$");
  return parts.length !== 4 || parts[0] !== "pbkdf2" || Number(parts[1]) < ITERATIONS;
}

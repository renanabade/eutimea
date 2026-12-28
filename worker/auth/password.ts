// worker/auth/password.ts — hash de senha com PBKDF2 (Web Crypto, disponível no Workers).
// Sem dependência nativa (bcrypt não roda no workerd). Formato armazenado em
// auth_identities.secret: `pbkdf2$<iters>$<saltB64>$<hashB64>`.

// PBKDF2-HMAC-SHA256. O workerd (Cloudflare Workers) TRAVA em 100k iterações — pedir mais
// lança NotSupportedError em RUNTIME na produção (o miniflare local aceita 600k, o que
// mascarava o bug: registro passava no dev e dava 500 no deploy). 100k é o TETO da
// plataforma pra PBKDF2 (abaixo dos 600k da OWASP; pra mais custo é trocar de KDF, NUNCA
// subir este número — subir re-quebra o registro em produção). O custo fica gravado em
// cada hash, então verify é por-hash e senhas de custo diferente ainda verificam
// (needsRehash re-hasheia no próximo login).
const ITERATIONS = 100_000;
const KEY_LEN = 32; // bytes
const HASH = "SHA-256";

// Hash "fantasma" com o custo atual. Rodar um verify contra ele quando o e-mail não
// existe iguala o tempo de resposta e não vaza existência de conta por latência
// (timing enumeration). Valores aleatórios fixos — nunca correspondem a senha alguma.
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

/** Comparação em tempo ~constante para o hash derivado. */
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

/** Hash desatualizado (formato inválido ou custo abaixo do atual) → re-hashear no login. */
export function needsRehash(stored: string): boolean {
  const parts = stored.split("$");
  return parts.length !== 4 || parts[0] !== "pbkdf2" || Number(parts[1]) < ITERATIONS;
}

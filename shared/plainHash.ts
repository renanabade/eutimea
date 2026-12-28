// shared/plainHash.ts — CAS (compare-and-swap) por hash do texto claro, usado por
// POST /writing/enc/commit (CHECKLIST_CIFRA, modo de falha #10).
//
// O bug que isso fecha: aba A cifra a versão X de uma página; ANTES de comitar, outro
// dispositivo grava a versão Y em claro (enc ainda é 0, então o PATCH comum aceita); aba A chama
// o commit achando que ainda vale — sem checagem, o UPDATE apaga o claro e Y morre pra sempre,
// sobrando só o ciphertext de X. A defesa: o worker só apaga o claro se o hash do que está
// GRAVADO agora bater com o hash do que foi cifrado. Se mudou, a linha fica de fora (claro +
// cifrado convivendo — estado íntegro, o leitor usa o claro porque `enc` continua 0).
//
// Mesma fórmula nos dois lados (cliente cifra e manda o hash; worker recalcula e compara) —
// se divergissem, o commit nunca bateria e a migração travaria pra sempre.

/** Concatenação canônica e inequívoca de título+corpo: prefixar cada campo com o próprio
 *  COMPRIMENTO evita a ambiguidade de concatenar puro ("ab"+"c" e "a"+"bc" não podem colidir). */
function canonicalPair(title: string, body: string): string {
  return `${title.length}:${title}:${body.length}:${body}`;
}

/** SHA-256 em hex minúsculo do par canônico. WebCrypto (`crypto.subtle`) existe tanto no browser
 *  quanto no runtime dos Workers — zero dependência de Node aqui. */
export async function plainPairHash(title: string, body: string): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalPair(title, body));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Formato do hash aceito pelo schema (`shared/schemas.ts`): hex de 32 bytes = 64 chars. */
export const PLAIN_SHA256_HEX_LENGTH = 64;

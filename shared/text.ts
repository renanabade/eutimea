// shared/text.ts — dobra de texto para BUSCA e COMPARAÇÃO (puro, sem DOM, sem dependência).
//
// "Dobrar" = baixar caixa e tirar acento, pra "cafe" achar "café" e "CAFÉ" achar "cafe".
// O detalhe que exige código em vez de um one-liner: a busca precisa devolver o TRECHO ORIGINAL
// (com acento, com a caixa que a pessoa escreveu — é dado do usuário, CONTRACTS §8). Como a dobra
// pode mudar o comprimento, guardamos um MAPA de índice-dobrado → índice-original; sem ele o
// destaque sai deslocado exatamente nas palavras acentuadas, que em português são a maioria.

/** Texto dobrado + mapa posicional de volta ao original. `map[i]` = índice, no original, do
 *  caractere que gerou `folded[i]`. `map` tem o mesmo comprimento de `folded`. */
export interface Folded {
  folded: string;
  map: number[];
}

/** Dobra preservando offsets. Itera por CODE POINT (`for..of`), não por unidade UTF-16: emoji e
 *  outros pares substitutos contam como um caractere só, senão o mapa desanda depois deles. */
export function foldForSearch(s: string): Folded {
  let folded = "";
  const map: number[] = [];
  let i = 0; // índice em UNIDADES UTF-16 no original (o que slice/indexOf usam)
  for (const ch of s) {
    // NFD separa a letra do acento; o primeiro code point é a letra base.
    const base = ch.normalize("NFD")[0]!.toLowerCase();
    // toLowerCase pode render mais de um caractere (ex.: "İ"): todos apontam pro mesmo original.
    for (const c of base) {
      folded += c;
      map.push(i);
    }
    i += ch.length;
  }
  return { folded, map };
}

/** Dobra simples, sem mapa — pra comparar/deduplicar nomes (autocomplete de exercício). */
export function foldSimple(s: string): string {
  let out = "";
  for (const ch of s) out += ch.normalize("NFD")[0]!.toLowerCase();
  return out;
}

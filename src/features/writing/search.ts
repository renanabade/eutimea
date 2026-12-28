// src/features/writing/search.ts — busca dentro do Caderno (client-side, sem endpoint novo).
//
// Por que existe: até aqui o Caderno não tinha busca NENHUMA. Com o teto de 500 nós por conta,
// isso transforma o lugar num cemitério — escrever é fácil, reencontrar é impossível. Toda a
// árvore já vem carregada em memória (GET /writing devolve os corpos), então dá pra achar sem
// pedir nada ao servidor.
//
// Puro de propósito: o vitest roda em node, sem DOM. O componente só desenha o que sai daqui.

import { foldForSearch, foldSimple } from "@shared/text";

/** Página já dobrada, pronta pra comparar. Montada UMA vez por resposta do servidor — nunca por
 *  tecla digitada, senão dobrar 500 corpos a cada caractere trava o campo. */
export interface Indexed {
  id: string;
  kind: "folder" | "page";
  title: string;
  body: string;
  foldedTitle: string;
  foldedBody: string;
  /** índice-dobrado → índice-original do corpo, pra o trecho sair com acento e caixa certos */
  bodyMap: number[];
}

export interface Hit {
  id: string;
  /** trecho do corpo com o termo no meio; vazio quando o casamento foi só no título */
  snippet: string;
  /** posição do termo DENTRO de `snippet` (pra destacar sem re-procurar) */
  at: number;
  len: number;
  inTitle: boolean;
}

/** Teto por página: corpo vai até 100k, e dobrar tudo de 500 páginas custaria caro em memória sem
 *  ganho real — quem escreveu 30 mil caracteres numa página encontra pelo começo dela. */
const SCAN_MAX = 30_000;
const AROUND = 44; // caracteres de contexto de cada lado do termo

export function buildIndex(pages: { id: string; kind: "folder" | "page"; title: string; body: string }[]): Indexed[] {
  return pages.map((p) => {
    const body = p.body.slice(0, SCAN_MAX);
    const folded = foldForSearch(body);
    return {
      id: p.id,
      kind: p.kind,
      title: p.title,
      body,
      foldedTitle: foldSimple(p.title),
      foldedBody: folded.folded,
      bodyMap: folded.map,
    };
  });
}

export function searchPages(index: Indexed[], query: string, limit = 40): Hit[] {
  const q = foldSimple(query.trim());
  if (!q) return [];
  const out: Hit[] = [];

  for (const item of index) {
    const inTitle = item.foldedTitle.includes(q);
    // indexOf, não regex: o termo é digitado pela pessoa e viraria padrão inválido (ou ReDoS)
    const at = item.foldedBody.indexOf(q);

    if (!inTitle && at === -1) continue;

    if (at === -1) {
      out.push({ id: item.id, snippet: "", at: 0, len: 0, inTitle });
    } else {
      // volta pro texto ORIGINAL pela ponte de offsets — sem ela o trecho sai deslocado
      // exatamente nas palavras acentuadas, que em português são quase todas
      const start = item.bodyMap[at] ?? 0;
      const endFolded = Math.min(at + q.length, item.bodyMap.length) - 1;
      const end = (item.bodyMap[endFolded] ?? start) + 1;

      const from = Math.max(0, start - AROUND);
      const to = Math.min(item.body.length, end + AROUND);
      const prefix = from > 0 ? "…" : "";
      const suffix = to < item.body.length ? "…" : "";
      out.push({
        id: item.id,
        snippet: prefix + item.body.slice(from, to).replace(/\s+/g, " ") + suffix,
        at: prefix.length + (start - from),
        len: end - start,
        inTitle,
      });
    }
    if (out.length >= limit) break;
  }

  // quem casou no título primeiro: é o que a pessoa costuma estar procurando
  return out.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
}

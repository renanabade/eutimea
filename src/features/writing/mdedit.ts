// src/features/writing/mdedit.ts — a lógica de edição do Caderno, PURA (sem React, sem DOM).
//
// Por que módulo separado: o vitest roda em `environment: "node"`, sem jsdom e sem
// testing-library. O que precisa de teste tem que sair do componente — e isto precisa, porque
// "negrito" tem cinco casos de borda que ninguém acerta de primeira.
//
// Toda função devolve um PATCH mínimo (o menor pedaço a substituir), nunca o texto inteiro. É o
// que permite ao componente aplicar via `document.execCommand("insertText")`: aí o navegador
// dispara um evento `input` REAL, o `onChange` que já existe roda, e o autosave com `editSeq`
// segue funcionando sem nenhuma lógica duplicada no handler de teclado.

/** Estado da seleção lido do <textarea>. */
export interface Sel {
  value: string;
  start: number;
  end: number;
}

/** Substituição mínima + onde a seleção fica depois. */
export interface Patch {
  from: number;
  to: number;
  text: string;
  selStart: number;
  selEnd: number;
}

export type InlineMarker = "**" | "*" | "`";
export type LineKind = "h1" | "h2" | "h3" | "ul" | "ol" | "task" | "quote";

/** Caractere que conta como "palavra" ao expandir a seleção. `\p{L}` é unicode: sem isso
 *  "coração" e "Ünïcô" quebram no meio do acento. */
const WORD = /[\p{L}\p{N}_'’-]/u;

/** Qualquer prefixo de bloco no começo da linha: título, bullet, tarefa, numerada, citação. */
const BLOCK_PREFIX = /^(\s*)(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+|>\s+)/;

const LINE_MARK: Record<LineKind, string> = {
  h1: "# ",
  h2: "## ",
  h3: "### ",
  ul: "- ",
  ol: "1. ",
  task: "- [ ] ",
  quote: "> ",
};

// ---------------------------------------------------------------------------- inline (negrito…)

/** Liga/desliga um marcador inline na seleção. Detecta o estado atual em TRÊS formas — sem a
 *  terceira, aplicar negrito dentro de um trecho já negrito produzia `**a **b** c**`, que é
 *  markdown quebrado e o parser renderiza errado. */
export function toggleInline(s: Sel, marker: InlineMarker): Patch {
  const { value } = s;
  const n = marker.length;
  let { start, end } = s;

  // 1) sem seleção: pega a palavra sob o cursor. Sem palavra (espaço, linha vazia), abre o par
  //    e deixa o cursor no meio — a pessoa digita já formatado.
  if (start === end) {
    let a = start;
    let b = start;
    while (a > 0 && WORD.test(value[a - 1]!)) a--;
    while (b < value.length && WORD.test(value[b]!)) b++;
    if (a === b) {
      return { from: start, to: start, text: marker + marker, selStart: start + n, selEnd: start + n };
    }
    start = a;
    end = b;
  }

  const inner = value.slice(start, end);

  // 2a) a seleção JÁ inclui os marcadores: `**texto**` selecionado inteiro.
  if (inner.length >= 2 * n && inner.startsWith(marker) && inner.endsWith(marker)) {
    const bare = inner.slice(n, inner.length - n);
    return { from: start, to: end, text: bare, selStart: start, selEnd: start + bare.length };
  }

  // 2b) os marcadores estão FORA da seleção: `**[texto]**`.
  if (value.slice(start - n, start) === marker && value.slice(end, end + n) === marker) {
    return { from: start - n, to: end + n, text: inner, selStart: start - n, selEnd: start - n + inner.length };
  }

  // 2c) a seleção está DENTRO de um trecho maior já marcado: `**a [b] c**` → desembrulha o trecho
  //     inteiro. Um parágrafo vazio (\n\n) corta a busca: marcador não atravessa bloco.
  const open = value.lastIndexOf(marker, start - 1);
  const close = value.indexOf(marker, end);
  if (open !== -1 && close !== -1) {
    const before = value.slice(open + n, start);
    const after = value.slice(end, close);
    if (!before.includes("\n\n") && !after.includes("\n\n")) {
      // `*` dentro de `**` é o mesmo caractere: só desembrulha se o par for REALMENTE deste marcador
      const isBoldPair =
        marker === "*" && (value.slice(open - 1, open) === "*" || value.slice(close + 1, close + 2) === "*");
      if (!isBoldPair) {
        const bare = value.slice(open + n, close);
        return {
          from: open,
          to: close + n,
          text: bare,
          selStart: open + before.length,
          selEnd: open + before.length + inner.length,
        };
      }
    }
  }

  // 3) envolver. Espaço de borda sai de dentro dos marcadores (`**texto **` é inválido).
  const lead = inner.length - inner.trimStart().length;
  const tail = inner.length - inner.trimEnd().length;
  const core = inner.slice(lead, inner.length - tail);
  if (!core) {
    return { from: start, to: end, text: inner, selStart: start, selEnd: end };
  }
  const text = inner.slice(0, lead) + marker + core + marker + inner.slice(inner.length - tail);
  return { from: start, to: end, text, selStart: start + lead + n, selEnd: start + lead + n + core.length };
}

// ----------------------------------------------------------------------------- linha (título…)

/** Liga/desliga um prefixo de bloco em TODAS as linhas tocadas pela seleção. Se o prefixo que
 *  saiu era exatamente o que se pediu, ele fica removido — isso É o toggle-off. */
export function toggleLine(s: Sel, kind: LineKind): Patch {
  const { value } = s;
  const from = value.lastIndexOf("\n", s.start - 1) + 1;
  const nlAfter = value.indexOf("\n", s.end);
  const to = nlAfter === -1 ? value.length : nlAfter;

  const mark = LINE_MARK[kind];
  const lines = value.slice(from, to).split("\n");
  // se TODAS já têm o prefixo pedido, o gesto é remover (senão, uniformiza pondo em todas)
  const allMarked = lines.every((l) => strippedKind(l) === kind);

  let ord = 0;
  const out = lines.map((line) => {
    const m = BLOCK_PREFIX.exec(line);
    const indent = m ? m[1]! : /^\s*/.exec(line)![0];
    const bare = m ? line.slice(m[0].length) : line.slice(indent.length);
    if (allMarked) return indent + bare;
    if (kind === "ol") {
      ord += 1;
      return `${indent}${ord}. ${bare}`;
    }
    return indent + mark + bare;
  });

  const text = out.join("\n");
  const delta = text.length - (to - from);
  // a seleção acompanha o deslocamento da ÚLTIMA linha; o começo acompanha o da primeira
  const firstDelta = out[0]!.length - lines[0]!.length;
  return {
    from,
    to,
    text,
    selStart: Math.max(from, s.start + firstDelta),
    selEnd: Math.max(from, s.end + delta),
  };
}

/** Que tipo de bloco a linha já é (ou null). */
function strippedKind(line: string): LineKind | null {
  const m = BLOCK_PREFIX.exec(line);
  if (!m) return null;
  const p = m[2]!;
  if (p.startsWith("#")) {
    const h = p.trimEnd().length;
    return h === 1 ? "h1" : h === 2 ? "h2" : "h3";
  }
  if (p.startsWith(">")) return "quote";
  if (/^\d/.test(p)) return "ol";
  if (m[3]) return "task";
  return "ul";
}

// ------------------------------------------------------------------------------- Enter esperto

/** Enter que continua a lista. `null` = deixa o navegador fazer o normal. */
export function smartEnter(s: Sel): Patch | null {
  if (s.start !== s.end) return null;
  const { value } = s;
  const from = value.lastIndexOf("\n", s.start - 1) + 1;
  const line = value.slice(from, s.start);
  const m = /^(\s*)([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
  if (!m) return null;

  const [, indent, bullet, box, content] = m as unknown as [string, string, string, string | undefined, string];

  // item vazio: Enter SAI da lista (apaga o marcador) em vez de criar outro item vazio
  if (!content.trim()) {
    return { from, to: s.start, text: "", selStart: from, selEnd: from };
  }

  const nextBullet = /^\d+\.$/.test(bullet) ? `${parseInt(bullet, 10) + 1}.` : bullet;
  const text = `\n${indent}${nextBullet} ${box ? "[ ] " : ""}`;
  const at = s.start + text.length;
  return { from: s.start, to: s.start, text, selStart: at, selEnd: at };
}

// ------------------------------------------------------------------------------ tarefa / conta

/** Alterna `- [ ]` ↔ `- [x]` numa linha específica. Usado pelo checkbox do modo leitura, onde a
 *  pessoa clica no glifo e não passa pelo textarea. Linha que não é tarefa volta igual. */
export function toggleTaskLine(body: string, lineIndex: number): string {
  const lines = body.split("\n");
  const line = lines[lineIndex];
  if (line === undefined) return body;
  const m = /^(\s*[-*+]\s+\[)([ xX])(\]\s?)/.exec(line);
  if (!m) return body;
  lines[lineIndex] = m[1]! + (m[2] === " " ? "x" : " ") + m[3]! + line.slice(m[0].length);
  return lines.join("\n");
}

/** Palavras de verdade (não `split(" ")`, que conta pontuação e quebra com acento). */
export function countWords(body: string): number {
  return (body.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
}

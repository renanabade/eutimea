// worker/lib/assistantProvenance.ts — O TEXTO DA PESSOA É DELA.
//
// O caso que originou este arquivo é pequeno de descrever e grande de consequência: a pessoa
// mandou "GEO" e o Assistente gravou "Geografia". A disciplina era Geologia. Duas falhas numa só —
// o modelo expandiu uma sigla que não devia expandir, e expandiu errado.
//
// A causa não é o modelo ser ruim nisso. É arquitetural: hoje TODO título persistido é uma string
// que o modelo REEMITIU. Entre o que a pessoa escreveu e o que foi para o banco existe uma
// passagem por um gerador de texto, e um gerador de texto normaliza, traduz, completa e corrige —
// é literalmente o trabalho dele. Nada no caminho conferia se o que chegou ao banco ainda era o
// que a pessoa tinha escrito.
//
// A regra é uma só: campos que a PESSOA nomeia são copiados do turno dela, nunca aceitos como
// reescrita. Este módulo não tenta adivinhar semântica — ele só devolve ao texto a grafia que a
// pessoa usou, quando ela existe no turno.

/** Classes de texto (§26 do briefing). Só `verbatim` tem regra própria aqui; `normalized` é o que
 *  os validadores canônicos já tratam (data, hora, dia da semana) e `generated` é o que o produto
 *  nomeia sozinho, com nome canônico localizado. */
export type AssistantTextClass = "verbatim" | "normalized" | "generated";

/** Caminhos simples dentro dos argumentos de uma capability:
 *    "title"          campo string
 *    "books[]"        array de string
 *    "items[].title"  array de objeto, um campo dele
 *  Deliberadamente pobre: um seletor genérico seria mais poder do que a política precisa, e mais
 *  chance de aplicar a regra onde ela não vale. */
export type AssistantTextPolicy = Record<string, AssistantTextClass>;

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

/**
 * Token "de código": sigla, abreviação ou identificador — a classe de texto que NUNCA pode ser
 * expandida, porque a expansão é um palpite sobre o que a pessoa quis dizer.
 *
 * Dois formatos, e os dois vêm de exemplos reais do briefing:
 *   GEO, POOA, BD, CS50X   maiúsculas (2 a 10 letras)
 *   MATH-101, B-02, BRA2E19, CS50x   letras com dígito ou hífen no meio
 *
 * "Prova", "Segunda" e qualquer palavra comum capitalizada ficam de fora: a primeira letra
 * maiúscula não faz sigla.
 */
export function isCodeLikeToken(token: string): boolean {
  if (token.length < 2 || token.length > 12) return false;
  if (/^\p{Lu}{2,10}$/u.test(token)) return true;
  return /\d/.test(token) && /\p{L}/u.test(token) && /^[\p{L}\d-]+$/u.test(token);
}

function tokensOf(message: string): string[] {
  return message.split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
}

/**
 * Devolve ao valor a grafia que a PESSOA usou.
 *
 * Palavra por palavra: se a palavra que o modelo escreveu não aparece no turno, mas existe no turno
 * um token de código do qual ela é a expansão (o token é prefixo dela), a palavra volta a ser o
 * token. É assim que "Geografia" e "Geologia" voltam a ser "GEO" — e é assim que o conserto vale
 * para a expansão CERTA também, porque expandir já era o erro.
 *
 * O que este código NUNCA faz: inventar. Ele só usa texto que está no turno. Um título que a pessoa
 * escreveu por extenso continua por extenso; um título que o modelo montou sem nenhuma sigla
 * correspondente no turno passa intacto.
 */
export function preserveUserSpelling(message: string, value: string): string {
  const codeTokens = tokensOf(message).filter(isCodeLikeToken);
  if (codeTokens.length === 0) return value;
  const inMessage = new Set(tokensOf(message).map(fold));

  // SIGLA ABERTA POR EXTENSO. "POOA" → "Programação Orientada a Objetos" não é uma expansão por
  // prefixo, é um acrônimo aberto — e a regra palavra a palavra abaixo não o alcança. Aqui as
  // iniciais das palavras de verdade (as de 2+ letras; "a", "de" e "e" não contam) são comparadas
  // com os tokens de código do turno. Só troca quando o valor INTEIRO é a abertura do token e o
  // token não aparece nele.
  const words = value
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  if (words.length >= 2 && !words.some((word) => codeTokens.some((token) => fold(token) === fold(word)))) {
    const initials = words
      .filter((word) => word.length >= 2)
      .map((word) => fold(word)[0])
      .join("");
    if (initials.length >= 2) {
      const acronym = codeTokens.find((token) => {
        const folded = fold(token);
        // Distância de no máximo uma letra: "pooa" abre em "poo" (a conectiva "a" não conta) e
        // "bd" em "bd". Sem esse limite, uma palavra inteira gritada em maiúsculas no turno
        // ("GEOGRAFIA") engoliria qualquer valor de duas palavras que começasse com G e E.
        if (Math.abs(folded.length - initials.length) > 1) return false;
        return folded === initials || folded.startsWith(initials) || initials.startsWith(folded);
      });
      if (acronym) return acronym;
    }
  }

  let changed = false;
  const repaired = value
    .split(/(\s+)/)
    .map((word) => {
      if (/^\s*$/.test(word)) return word;
      const core = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (!core) return word;
      const folded = fold(core);
      // A palavra existe no turno tal como está: nada a consertar.
      if (inMessage.has(folded)) return word;
      const source = codeTokens.find((token) => {
        const foldedToken = fold(token);
        return foldedToken !== folded && folded.startsWith(foldedToken) && folded.length > foldedToken.length;
      });
      if (!source) return word;
      changed = true;
      return word.replace(core, source);
    })
    .join("");
  return changed ? repaired : value;
}

type TextSpan = { value: string; start: number; end: number };

/** Tokens com posição no texto original. A comparação ignora caixa/acento, mas o retorno é sempre
 *  o span literal escrito pela pessoa — inclusive pontuação interna, @ de username e hífen. */
function textSpans(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  const pattern = /[@#]?[\p{L}\p{N}](?:[\p{L}\p{N}_.’'-]*[\p{L}\p{N}])?/gu;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    spans.push({ value: match[0], start, end: start + match[0].length });
  }
  return spans;
}

function sourceSpan(message: string, candidate: string): string | null {
  candidate = candidate.trim();
  const source = textSpans(message);
  const candidateSpans = textSpans(candidate);
  const wanted = candidateSpans.map((span) => fold(span.value));
  if (wanted.length === 0) return null;
  const prefix = candidate.slice(0, candidateSpans[0]!.start);
  const suffix = candidate.slice(candidateSpans.at(-1)!.end);
  let fallback: string | null = null;
  for (let start = 0; start + wanted.length <= source.length; start += 1) {
    if (!wanted.every((token, offset) => fold(source[start + offset]!.value) === token)) continue;
    let left = source[start]!.start,
      right = source[start + wanted.length - 1]!.end;
    // Tokens find the words; copy boundary punctuation only when it is also
    // present beside those words in the original (e.g. C++ or task (revised)).
    const hasPrefix = left >= prefix.length && message.slice(left - prefix.length, left) === prefix;
    const hasSuffix = message.slice(right, right + suffix.length) === suffix;
    if (hasPrefix) left -= prefix.length;
    if (hasSuffix) right += suffix.length;
    const literal = message.slice(left, right);
    if (hasPrefix && hasSuffix) return literal;
    fallback ??= literal; // Prefer the exact boundary later, e.g. "replace C with C++".
  }
  return fallback;
}

export class AssistantTextProvenanceError extends Error {
  constructor() {
    super("text_not_in_user_message");
    this.name = "AssistantTextProvenanceError";
  }
}

function verbatimValue(message: string, value: string): string {
  const repaired = preserveUserSpelling(message, value);
  const span = sourceSpan(message, repaired);
  if (span === null) throw new AssistantTextProvenanceError();
  return span;
}

/** Aplica a política de texto de uma capability sobre os argumentos já validados pelo schema.
 *  Devolve uma cópia — os argumentos originais continuam disponíveis para o trace. */
export function applyTextPolicy<T>(args: T, policy: AssistantTextPolicy | undefined, message: string): T {
  if (!policy) return args;
  const next = structuredClone(args) as Record<string, unknown>;
  for (const [path, textClass] of Object.entries(policy)) {
    if (textClass !== "verbatim") continue;
    const arrayField = path.match(/^([\w]+)\[\](?:\.([\w]+))?$/);
    if (arrayField) {
      const [, field, key] = arrayField;
      const list = next[field!];
      if (!Array.isArray(list)) continue;
      next[field!] = list.map((entry) => {
        if (key === undefined) return typeof entry === "string" ? verbatimValue(message, entry) : entry;
        if (!entry || typeof entry !== "object") return entry;
        const row = entry as Record<string, unknown>;
        return typeof row[key] === "string" ? { ...row, [key]: verbatimValue(message, row[key] as string) } : row;
      });
      continue;
    }
    if (typeof next[path] === "string") next[path] = verbatimValue(message, next[path] as string);
  }
  return next as T;
}

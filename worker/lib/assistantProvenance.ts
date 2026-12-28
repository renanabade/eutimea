// worker/lib/assistantProvenance.ts: THE PERSON'S TEXT IS THEIRS.
//
// The case that started this file is small to describe and large in consequence: the person sent "GEO" and the
// Assistant saved "Geografia". The subject was Geology. Two failures in one: the model expanded an acronym it
// should not expand, and expanded it wrong.
//
// The cause is not that the model is bad at this. It is architectural: today EVERY persisted title is a string the
// model RE-EMITTED. Between what the person wrote and what went to the database there is a pass through a text
// generator, and a text generator normalizes, translates, completes and corrects; that is literally its job.
// Nothing along the way checked whether what reached the database was still what the person had written.
//
// There is only one rule: fields the PERSON names are copied from their turn, never accepted as a rewrite. This
// module does not try to guess semantics: it only gives the text back the spelling the person used, when it exists
// in the turn.

/**
 * Text classes (§26 of the briefing). Only `verbatim` has its own rule here; `normalized` is what the canonical
 * validators already handle (date, time, weekday) and `generated` is what the product names on its own, with a
 * localized canonical name.
 */
export type AssistantTextClass = "verbatim" | "normalized" | "generated";

/**
 * Simple paths inside a capability's arguments:
 *    "title" string field
 *    "books[]" array of strings
 *    "items[].title" array of objects, one field of it
 *  Deliberately poor: a generic selector would be more power than the policy needs, and more chance of applying the
 *  rule where it does not hold.
 */
export type AssistantTextPolicy = Record<string, AssistantTextClass>;

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

/**
 * "Code" token: acronym, abbreviation or identifier, the class of text that can NEVER be expanded, because the
 * expansion is a guess about what the person meant.
 *
 * Two formats, both from real examples in the briefing:
 *   GEO, POOA, BD, CS50X uppercase (2 to 10 letters)
 *   MATH-101, B-02, BRA2E19, CS50x letters with a digit or hyphen inside
 *
 * "Prova", "Segunda" and any common capitalized word are left out: a capital first letter does not make an acronym.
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
 * Gives the value back the spelling the PERSON used.
 *
 * Word by word: if the word the model wrote does not appear in the turn, but the turn has a code token of which it
 * is the expansion (the token is its prefix), the word goes back to being the token. That is how "Geografia" and
 * "Geologia" go back to "GEO", and how the fix also applies to the RIGHT expansion, because expanding was already
 * the error.
 *
 * What this code NEVER does: invent. It only uses text that is in the turn. A title the person wrote out in full
 * stays in full; a title the model assembled with no matching acronym in the turn passes through intact.
 */
export function preserveUserSpelling(message: string, value: string): string {
  const codeTokens = tokensOf(message).filter(isCodeLikeToken);
  if (codeTokens.length === 0) return value;
  const inMessage = new Set(tokensOf(message).map(fold));

  // ACRONYM SPELLED OUT. "POOA" → "Programação Orientada a Objetos" is not a prefix expansion, it is an opened
  // acronym, and the word-by-word rule below does not reach it. Here the initials of the real words (those with 2+
  // letters; "a", "de" and "e" do not count) are compared with the turn's code tokens. It only swaps when the WHOLE
  // value is the expansion of the token and the token does not appear in it.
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
        // A distance of at most one letter: "pooa" opens to "poo" (the connective "a" does not count) and "bd" to
        // "bd". Without this limit, a whole word shouted in capitals in the turn ("GEOGRAFIA") would swallow any
        // two-word value starting with G and E.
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
      // The word exists in the turn as is: nothing to fix.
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

/**
 * Tokens with their position in the original text. Comparison ignores case/accents, but the return is always the
 * literal span the person wrote, including internal punctuation, the @ of a username and hyphens.
 */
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

/**
 * Applies a capability's text policy to the arguments already validated by the schema. Returns a copy: the original
 * arguments remain available for the trace.
 */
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

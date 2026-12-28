// src/features/writing/mdedit.ts: the Notebook's editing logic, PURE (no React, no DOM).
//
// Why a separate module: vitest runs with `environment: "node"`, without jsdom or testing-library. Whatever needs
// testing has to leave the component, and this does, because "bold" has five edge cases that nobody gets right the
// first time.
//
// Every function returns a minimal PATCH (the smallest piece to replace), never the whole text. That is what lets
// the component apply it via `document.execCommand("insertText")`: then the browser fires a REAL `input` event, the
// existing `onChange` runs, and autosave with `editSeq` keeps working with no duplicated logic in the keyboard
// handler.

/** Selection state read from the <textarea>. */
export interface Sel {
  value: string;
  start: number;
  end: number;
}

/** Minimal replacement + where the selection ends up afterwards. */
export interface Patch {
  from: number;
  to: number;
  text: string;
  selStart: number;
  selEnd: number;
}

export type InlineMarker = "**" | "*" | "`";
export type LineKind = "h1" | "h2" | "h3" | "ul" | "ol" | "task" | "quote";

/**
 * Character that counts as a "word" when expanding the selection. `\p{L}` is unicode: without it "coração" and
 * "Ünïcô" break in the middle of the accent.
 */
const WORD = /[\p{L}\p{N}_'’-]/u;

/** Any block prefix at the start of the line: heading, bullet, task, numbered, quote. */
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

// --- inline (bold…) ---

/**
 * Toggles an inline marker on the selection. Detects the current state in THREE ways: without the third, applying
 * bold inside an already bold stretch produced `**a **b** c**`, which is broken markdown that the parser renders
 * wrong.
 */
export function toggleInline(s: Sel, marker: InlineMarker): Patch {
  const { value } = s;
  const n = marker.length;
  let { start, end } = s;

  // 1) without selection: takes the word under the cursor. Without a word (space, empty line), opens the pair and
  //    leaves the cursor in the middle: the person types already formatted.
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

  // 2a) the selection ALREADY includes the markers: `**text**` fully selected.
  if (inner.length >= 2 * n && inner.startsWith(marker) && inner.endsWith(marker)) {
    const bare = inner.slice(n, inner.length - n);
    return { from: start, to: end, text: bare, selStart: start, selEnd: start + bare.length };
  }

  // 2b) the markers are OUTSIDE the selection: `**[text]**`.
  if (value.slice(start - n, start) === marker && value.slice(end, end + n) === marker) {
    return { from: start - n, to: end + n, text: inner, selStart: start - n, selEnd: start - n + inner.length };
  }

  // 2c) the selection is INSIDE a larger already marked stretch: `**a [b] c**` → unwraps the whole stretch. An
  // empty paragraph (\n\n) stops the search: a marker does not cross blocks.
  const open = value.lastIndexOf(marker, start - 1);
  const close = value.indexOf(marker, end);
  if (open !== -1 && close !== -1) {
    const before = value.slice(open + n, start);
    const after = value.slice(end, close);
    if (!before.includes("\n\n") && !after.includes("\n\n")) {
      // `*` inside `**` is the same character: only unwrap if the pair REALLY belongs to this marker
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

  // 3) wrap. Edge spaces go outside the markers (`**text **` is invalid).
  const lead = inner.length - inner.trimStart().length;
  const tail = inner.length - inner.trimEnd().length;
  const core = inner.slice(lead, inner.length - tail);
  if (!core) {
    return { from: start, to: end, text: inner, selStart: start, selEnd: end };
  }
  const text = inner.slice(0, lead) + marker + core + marker + inner.slice(inner.length - tail);
  return { from: start, to: end, text, selStart: start + lead + n, selEnd: start + lead + n + core.length };
}

// --- line (heading…)

/**
 * Toggles a block prefix on ALL lines touched by the selection. If the prefix removed was exactly what was asked
 * for, it stays removed: that IS the toggle-off.
 */
export function toggleLine(s: Sel, kind: LineKind): Patch {
  const { value } = s;
  const from = value.lastIndexOf("\n", s.start - 1) + 1;
  const nlAfter = value.indexOf("\n", s.end);
  const to = nlAfter === -1 ? value.length : nlAfter;

  const mark = LINE_MARK[kind];
  const lines = value.slice(from, to).split("\n");
  // if ALL already have the requested prefix, the gesture is to remove it (otherwise, make all uniform by adding
  // it)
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
  // the selection end follows the shift of the LAST line; the start follows that of the first
  const firstDelta = out[0]!.length - lines[0]!.length;
  return {
    from,
    to,
    text,
    selStart: Math.max(from, s.start + firstDelta),
    selEnd: Math.max(from, s.end + delta),
  };
}

/** What block type the line already is (or null). */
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

// --- smart Enter ---

/** Enter that continues the list. `null` = lets the browser do the normal thing. */
export function smartEnter(s: Sel): Patch | null {
  if (s.start !== s.end) return null;
  const { value } = s;
  const from = value.lastIndexOf("\n", s.start - 1) + 1;
  const line = value.slice(from, s.start);
  const m = /^(\s*)([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
  if (!m) return null;

  const [, indent, bullet, box, content] = m as unknown as [string, string, string, string | undefined, string];

  // empty item: Enter LEAVES the list (removes the marker) instead of creating another empty item
  if (!content.trim()) {
    return { from, to: s.start, text: "", selStart: from, selEnd: from };
  }

  const nextBullet = /^\d+\.$/.test(bullet) ? `${parseInt(bullet, 10) + 1}.` : bullet;
  const text = `\n${indent}${nextBullet} ${box ? "[ ] " : ""}`;
  const at = s.start + text.length;
  return { from: s.start, to: s.start, text, selStart: at, selEnd: at };
}

// --- task / count

/**
 * Toggles `- [ ]` ↔ `- [x]` on a specific line. Used by the read-mode checkbox, where the person clicks the glyph
 * and does not go through the textarea. A line that is not a task is returned unchanged.
 */
export function toggleTaskLine(body: string, lineIndex: number): string {
  const lines = body.split("\n");
  const line = lines[lineIndex];
  if (line === undefined) return body;
  const m = /^(\s*[-*+]\s+\[)([ xX])(\]\s?)/.exec(line);
  if (!m) return body;
  lines[lineIndex] = m[1]! + (m[2] === " " ? "x" : " ") + m[3]! + line.slice(m[0].length);
  return lines.join("\n");
}

/** Real words (not `split(" ")`, which counts punctuation and breaks on accents). */
export function countWords(body: string): number {
  return (body.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
}

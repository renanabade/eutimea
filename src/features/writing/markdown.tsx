// src/features/writing/markdown.tsx: the Notebook's markdown-lite. The body is USER DATA (CONTRACTS §8): the render
// builds React ELEMENTS, never an HTML string, never dangerouslySetInnerHTML. That is what makes a `<script>` typed
// by the person come out as TEXT.
//
// Blocks: # ## ### · - list · 1. numbered · - [ ] task · > quote · ``` code · --- rule
// Inline: **bold** · *italic* · ***both*** · `code` · [text](url) · bare URL
//
// Rule that ties this file to mdedit.ts: every toolbar/shortcut gesture must have a branch HERE. If a button
// produces syntax this parser does not know, the person presses it and sees the raw character on screen.

import { Fragment, type ReactNode } from "react";

/**
 * Protocols that become a link. Browsers IGNORE control characters and spaces INSIDE the scheme, so
 * "java\tscript:alert(1)" really executes. The probe uses an ALLOW list (removes everything that cannot be part of
 * a scheme) instead of trying to enumerate the invisible ones, which is the list that always forgets one. Without a
 * recognized scheme it returns null and the text comes out verbatim (§8), never an <a>.
 */
export function safeHref(raw: string): string | null {
  const s = raw.trim();
  const probe = s.replace(/[^a-zA-Z0-9+\-.:\/@]/g, "").toLowerCase();
  return /^(https?:\/\/|mailto:)/.test(probe) ? s : null;
}

function link(href: string, label: string, key: number): ReactNode {
  const safe = safeHref(href);
  if (!safe) return <Fragment key={key}>{label}</Fragment>;
  return (
    <a key={key} href={safe} target="_blank" rel="noopener noreferrer nofollow">
      {label}
    </a>
  );
}

/**
 * An ordered scanner, not a split with alternation: with six patterns precedence becomes a trap (the italic `*`
 * eats the bold `**`, the backtick eats the rest). The order below is part of the contract: code first (content is
 * not reprocessed), `***` before `**`, `**` before `*`, autolink last.
 */
const INLINE = [
  { re: /^`([^`]+)`/, node: (m: RegExpExecArray, k: number) => <code key={k}>{m[1]}</code> },
  { re: /^\[([^\]\n]*)\]\(([^)\s]+)\)/, node: (m: RegExpExecArray, k: number) => link(m[2]!, m[1] || m[2]!, k) },
  {
    re: /^\*\*\*([^*\n]+)\*\*\*/,
    node: (m: RegExpExecArray, k: number) => (
      <strong key={k}>
        <em>{m[1]}</em>
      </strong>
    ),
  },
  { re: /^\*\*([^*\n]+)\*\*/, node: (m: RegExpExecArray, k: number) => <strong key={k}>{m[1]}</strong> },
  { re: /^\*([^*\n]+)\*/, node: (m: RegExpExecArray, k: number) => <em key={k}>{m[1]}</em> },
  { re: /^(https?:\/\/[^\s<>()[\]]+)/, node: (m: RegExpExecArray, k: number) => link(m[1]!, m[1]!, k) },
] as const;

function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = "";
  let i = 0;
  const flush = () => {
    if (buf) {
      out.push(<Fragment key={out.length}>{buf}</Fragment>);
      buf = "";
    }
  };

  while (i < text.length) {
    const rest = text.slice(i);
    let hit = false;
    for (const rule of INLINE) {
      const m = rule.re.exec(rest);
      if (m) {
        flush();
        out.push(rule.node(m, out.length));
        i += m[0].length;
        hit = true;
        break;
      }
    }
    if (!hit) {
      buf += text[i];
      i += 1;
    }
  }
  flush();
  return out;
}

/**
 * List item already classified: `line` is the index in the body, which the checkbox uses to know which line to
 * toggle without depending on matching the text.
 */
interface ListItem {
  task: boolean;
  checked: boolean;
  text: string;
  line: number;
}

export interface MarkdownOpts {
  /** Click on the read-mode checkbox. Without this, tasks render disabled. */
  onToggleTask?: (lineIndex: number) => void;
}

export function renderMarkdownLite(body: string, opts?: MarkdownOpts): ReactNode[] {
  const out: ReactNode[] = [];
  let para: string[] = [];
  let list: ListItem[] = [];
  let ordered = false;
  let quote: string[] = [];
  let code: string[] | null = null;

  const flushPara = () => {
    if (!para.length) return;
    out.push(
      <p key={out.length}>
        {para.map((line, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {renderInline(line)}
          </Fragment>
        ))}
      </p>,
    );
    para = [];
  };

  const flushList = () => {
    if (!list.length) return;
    const items = list.map((it) => (
      <li key={it.line} className={it.task ? "wr-task" : undefined}>
        {it.task ? (
          <>
            <button
              type="button"
              className="wr-task-box"
              role="checkbox"
              aria-checked={it.checked}
              aria-label={it.text}
              disabled={!opts?.onToggleTask}
              // the whole .wr-read enters editing on click: without this, checking a task would open the editor
              // along with it and the person would lose read mode on every tap
              onClick={(e) => {
                e.stopPropagation();
                opts?.onToggleTask?.(it.line);
              }}
            >
              {it.checked ? "✓" : ""}
            </button>
            <span className={it.checked ? "wr-task-done" : undefined}>{renderInline(it.text)}</span>
          </>
        ) : (
          renderInline(it.text)
        )}
      </li>
    ));
    out.push(ordered ? <ol key={out.length}>{items}</ol> : <ul key={out.length}>{items}</ul>);
    list = [];
    ordered = false;
  };

  const flushQuote = () => {
    if (!quote.length) return;
    out.push(
      <blockquote key={out.length}>
        {quote.map((l, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {renderInline(l)}
          </Fragment>
        ))}
      </blockquote>,
    );
    quote = [];
  };

  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  // classic for, not forEach: TypeScript does not track mutation of `code` inside a callback and would treat it as
  // `never` after the loop.
  const srcLines = body.split("\n");
  for (let idx = 0; idx < srcLines.length; idx += 1) {
    const line = srcLines[idx]!;
    // code block: everything inside comes out RAW, with no inline parsing
    if (/^```/.test(line)) {
      if (code === null) {
        flushAll();
        code = [];
      } else {
        out.push(
          <pre key={out.length}>
            <code>{code.join("\n")}</code>
          </pre>,
        );
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    // task BEFORE the generic bullet, otherwise "- [ ] x" becomes a regular item with "[ ]" in the text
    const task = /^\s*[-*+]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const num = /^\s*(\d+)\.\s+(.*)$/.exec(line);
    const quoteLine = /^>\s?(.*)$/.exec(line);
    const rule = /^\s*([-*_])\1{2,}\s*$/.test(line);

    if (rule) {
      flushAll();
      out.push(<hr key={out.length} />);
    } else if (heading) {
      flushAll();
      const Tag = (["h1", "h2", "h3"] as const)[heading[1]!.length - 1]!;
      out.push(<Tag key={out.length}>{renderInline(heading[2]!)}</Tag>);
    } else if (task) {
      flushPara();
      flushQuote();
      if (list.length && ordered) flushList();
      list.push({ task: true, checked: task[1] !== " ", text: task[2]!, line: idx });
    } else if (num) {
      flushPara();
      flushQuote();
      if (list.length && !ordered) flushList();
      ordered = true;
      list.push({ task: false, checked: false, text: num[2]!, line: idx });
    } else if (bullet) {
      flushPara();
      flushQuote();
      if (list.length && ordered) flushList();
      list.push({ task: false, checked: false, text: bullet[1]!, line: idx });
    } else if (quoteLine) {
      flushPara();
      flushList();
      quote.push(quoteLine[1]!);
    } else if (line.trim() === "") {
      flushAll();
    } else {
      flushList();
      flushQuote();
      para.push(line);
    }
  }

  // code block opened and never closed: shows what there is instead of swallowing the text
  if (code !== null)
    out.push(
      <pre key={out.length}>
        <code>{code.join("\n")}</code>
      </pre>,
    );
  flushAll();
  return out;
}

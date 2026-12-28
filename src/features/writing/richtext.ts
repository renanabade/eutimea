// src/features/writing/richtext.ts: the bridge between the stored markdown and the EDITABLE document.
//
// Why it exists: writing cannot have an "edit mode" with asterisks on screen. The surface is contentEditable, where
// the browser already does bold/italic live (execCommand) as in Word: select and format, or turn on bold and keep
// typing formatted. But the `body` is still pure markdown, because that is what encryption at rest, sharing and the
// read parser expect. This module does both translations.
//
// The core is PURE and testable (markdown ↔ blocks). Only the two thin ends touch the DOM, and they build with
// createElement/textContent, never innerHTML, so that a `<script>` typed by the person remains TEXT (CONTRACTS §8).

export interface Inline {
  text: string;
  bold?: boolean;
  em?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
}

export type Block =
  | { kind: "p" | "h1" | "h2" | "h3" | "quote"; inlines: Inline[] }
  | { kind: "li"; inlines: Inline[]; ordered: boolean; task: boolean; checked: boolean }
  | { kind: "code"; text: string }
  | { kind: "hr" }
  /** Compact internal link. The title does not go into the body: the id is stable when the page is renamed. */
  | { kind: "page"; pageId: string }
  /** Private Notebook image: the body stores only the id (CONTRACTS §20), never the image. */
  | { kind: "image"; imageId: string };

const PAGE_REFERENCE = /^\s*\[\[page:([a-zA-Z0-9_-]{1,160})\]\]\s*$/;
const IMAGE_REFERENCE = /^\s*\[\[image:([a-zA-Z0-9_-]{1,160})\]\]\s*$/;

export function imageReferenceFromMarkdown(line: string): string | null {
  return IMAGE_REFERENCE.exec(line)?.[1] ?? null;
}

export function imageReferenceMarkdown(imageId: string): string {
  return `[[image:${imageId}]]`;
}

export function pageReferenceFromMarkdown(line: string): string | null {
  return PAGE_REFERENCE.exec(line)?.[1] ?? null;
}

export function pageReferenceMarkdown(pageId: string): string {
  return `[[page:${pageId}]]`;
}

// --- markdown → blocks (PURE) ---

/**
 * Same allow list as the read parser: removes what cannot be part of a scheme before deciding, because the browser
 * ignores invisible characters INSIDE the scheme ("java\tscript:" executes).
 */
export function safeHref(raw: string): string | null {
  const s = raw.trim();
  const probe = s.replace(/[^a-zA-Z0-9+\-.:/@]/g, "").toLowerCase();
  return /^(https?:\/\/|mailto:)/.test(probe) ? s : null;
}

const INLINE_RULES: { re: RegExp; make: (m: RegExpExecArray) => Inline | null }[] = [
  { re: /^`([^`]+)`/, make: (m) => ({ text: m[1]!, code: true }) },
  {
    re: /^\[([^\]\n]*)\]\(([^)\s]+)\)/,
    make: (m) => {
      const href = safeHref(m[2]!);
      return href ? { text: m[1] || m[2]!, href } : null; // no valid scheme: falls back to raw text
    },
  },
  { re: /^\*\*\*([^*\n]+)\*\*\*/, make: (m) => ({ text: m[1]!, bold: true, em: true }) },
  { re: /^\*\*([^*\n]+)\*\*/, make: (m) => ({ text: m[1]!, bold: true }) },
  { re: /^\*([^*\n]+)\*/, make: (m) => ({ text: m[1]!, em: true }) },
  { re: /^~~([^~\n]+)~~/, make: (m) => ({ text: m[1]!, strike: true }) },
  { re: /^(https?:\/\/[^\s<>()[\]]+)/, make: (m) => ({ text: m[1]!, href: m[1]! }) },
];

function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  let i = 0;
  const flush = () => {
    if (buf) {
      out.push({ text: buf });
      buf = "";
    }
  };
  while (i < text.length) {
    const rest = text.slice(i);
    let hit = false;
    for (const rule of INLINE_RULES) {
      const m = rule.re.exec(rest);
      if (!m) continue;
      const node = rule.make(m);
      if (node) {
        flush();
        out.push(node);
      } else {
        buf += m[0];
      }
      i += m[0].length;
      hit = true;
      break;
    }
    if (!hit) {
      buf += text[i];
      i += 1;
    }
  }
  flush();
  return out.length ? out : [{ text: "" }];
}

export function mdToBlocks(md: string): Block[] {
  const out: Block[] = [];
  const lines = md.split("\n");
  let code: string[] | null = null;

  for (const line of lines) {
    if (/^```/.test(line)) {
      if (code === null) code = [];
      else {
        out.push({ kind: "code", text: code.join("\n") });
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }

    const pageId = pageReferenceFromMarkdown(line);
    if (pageId) {
      out.push({ kind: "page", pageId });
      continue;
    }
    const imageId = imageReferenceFromMarkdown(line);
    if (imageId) {
      out.push({ kind: "image", imageId });
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push({ kind: "hr" });
      continue;
    }

    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      out.push({ kind: (["h1", "h2", "h3"] as const)[h[1]!.length - 1]!, inlines: parseInline(h[2]!) });
      continue;
    }
    const task = /^\s*[-*+]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    if (task) {
      out.push({ kind: "li", ordered: false, task: true, checked: task[1] !== " ", inlines: parseInline(task[2]!) });
      continue;
    }
    const num = /^\s*(\d+)\.\s+(.*)$/.exec(line);
    if (num) {
      out.push({ kind: "li", ordered: true, task: false, checked: false, inlines: parseInline(num[2]!) });
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      out.push({ kind: "li", ordered: false, task: false, checked: false, inlines: parseInline(bullet[1]!) });
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      out.push({ kind: "quote", inlines: parseInline(q[1]!) });
      continue;
    }

    // an empty line between paragraphs does not become a block: the editable document already separates with <p>
    if (line.trim() === "") continue;
    out.push({ kind: "p", inlines: parseInline(line) });
  }
  if (code !== null) out.push({ kind: "code", text: code.join("\n") });
  return out;
}

// --- blocks → markdown (PURE) ---

function inlineToMd(n: Inline): string {
  let t = n.text;
  if (!t) return "";
  if (n.code) return "`" + t + "`";
  if (n.bold && n.em) t = `***${t}***`;
  else if (n.bold) t = `**${t}**`;
  else if (n.em) t = `*${t}*`;
  if (n.strike) t = `~~${t}~~`;
  // a link whose label IS the URL itself comes out bare: writing [x](x) is noise in the file
  if (n.href) t = n.href === n.text ? n.href : `[${t}](${n.href})`;
  return t;
}

/**
 * Blocks that touch without a blank line: consecutive items of the SAME list, and consecutive lines of the same
 * quote. Everything else gets breathing room, which is canonical markdown, and is what keeps the file readable
 * outside the app.
 */
function glued(prev: Block, b: Block): boolean {
  if (prev.kind === "li" && b.kind === "li") return prev.ordered === b.ordered && prev.task === b.task;
  return prev.kind === "quote" && b.kind === "quote";
}

export function blocksToMd(blocks: Block[]): string {
  const lines: string[] = [];
  let ord = 0;
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    if (!(b.kind === "li" && b.ordered)) ord = 0;
    if (prev && !glued(prev, b)) lines.push("");

    if (b.kind === "hr") {
      lines.push("---");
      return;
    }
    if (b.kind === "page") {
      lines.push(pageReferenceMarkdown(b.pageId));
      return;
    }
    if (b.kind === "image") {
      lines.push(imageReferenceMarkdown(b.imageId));
      return;
    }
    if (b.kind === "code") {
      lines.push("```", b.text, "```");
      return;
    }

    const text = b.inlines.map(inlineToMd).join("");
    if (b.kind === "li") {
      if (b.task) lines.push(`- [${b.checked ? "x" : " "}] ${text}`);
      else if (b.ordered) {
        ord += 1;
        lines.push(`${ord}. ${text}`);
      } else lines.push(`- ${text}`);
      return;
    }
    if (b.kind === "quote") {
      lines.push(`> ${text}`);
      return;
    }
    if (b.kind === "h1") {
      lines.push(`# ${text}`);
      return;
    }
    if (b.kind === "h2") {
      lines.push(`## ${text}`);
      return;
    }
    if (b.kind === "h3") {
      lines.push(`### ${text}`);
      return;
    }
    lines.push(text);
  });
  return lines.join("\n");
}

/**
 * Shortcut: markdown → normalized markdown. Serves to prove, in the test, that the round trip neither loses nor
 * invents markup.
 */
export const roundTrip = (md: string): string => blocksToMd(mdToBlocks(md));

// --- DOM ends (thin, no innerHTML)

/**
 * Builds the editable document. ALWAYS uses createElement/textContent, never innerHTML, so that a `<script>`
 * written by the person remains text (§8). It is the inverse of `domToMd`.
 */
export function blocksToDom(blocks: Block[], doc: Document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  let list: HTMLElement | null = null;
  let listKey = "";

  const inlineNodes = (inlines: Inline[], into: HTMLElement) => {
    for (const n of inlines) {
      if (!n.text) continue;
      let node: HTMLElement | Text = doc.createTextNode(n.text);
      if (n.code) {
        const e = doc.createElement("code");
        e.appendChild(node);
        node = e;
      }
      if (n.em) {
        const e = doc.createElement("em");
        e.appendChild(node);
        node = e;
      }
      if (n.bold) {
        const e = doc.createElement("strong");
        e.appendChild(node);
        node = e;
      }
      if (n.strike) {
        const e = doc.createElement("s");
        e.appendChild(node);
        node = e;
      }
      if (n.href) {
        const a = doc.createElement("a");
        a.href = n.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer nofollow";
        a.appendChild(node);
        node = a;
      }
      into.appendChild(node);
    }
    // an empty block needs a <br> so the cursor has somewhere to land (otherwise contentEditable collapses it)
    if (!into.childNodes.length) into.appendChild(doc.createElement("br"));
  };

  for (const b of blocks) {
    if (b.kind === "li") {
      const key = `${b.ordered ? "ol" : "ul"}:${b.task}`;
      if (!list || listKey !== key) {
        list = doc.createElement(b.ordered ? "ol" : "ul");
        if (b.task) list.dataset.task = "1";
        listKey = key;
        frag.appendChild(list);
      }
      const li = doc.createElement("li");
      if (b.task) {
        li.dataset.task = b.checked ? "x" : " ";
        // the little box is CSS decoration (::before): keeping it out of the text flow prevents contentEditable
        // from letting the person delete/edit the marker by accident
      }
      inlineNodes(b.inlines, li);
      list.appendChild(li);
      continue;
    }
    list = null;
    listKey = "";
    if (b.kind === "hr") {
      frag.appendChild(doc.createElement("hr"));
      continue;
    }
    if (b.kind === "image") {
      const img = doc.createElement("img");
      img.dataset.imageRef = b.imageId;
      img.src = `/api/writing/images/${encodeURIComponent(b.imageId)}`;
      img.alt = "";
      img.loading = "lazy";
      frag.appendChild(img);
      continue;
    }
    if (b.kind === "page") {
      const ref = doc.createElement("div");
      ref.dataset.pageRef = b.pageId;
      ref.textContent = "Página";
      frag.appendChild(ref);
      continue;
    }
    if (b.kind === "code") {
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      code.textContent = b.text;
      pre.appendChild(code);
      frag.appendChild(pre);
      continue;
    }
    const tag = b.kind === "quote" ? "blockquote" : b.kind;
    const el = doc.createElement(tag);
    inlineNodes(b.inlines, el);
    frag.appendChild(el);
  }
  if (!frag.childNodes.length) {
    // The <br> here is for the SAME reason as the empty block above, and it was missing only on this path: the
    // BLANK PAGE, which is exactly where everyone starts. A <p></p> with nothing inside has ZERO height: clicking
    // to write found no block, the cursor landed at the root of the editable, and there `formatBlock` has nothing
    // to format. It was the cause of "I write # and press space, the # disappears and does not become a heading" on
    // a freshly created page.
    const p = doc.createElement("p");
    p.appendChild(doc.createElement("br"));
    frag.appendChild(p);
  }
  return frag;
}

/**
 * Tags that occupy their own LINE in the document. They exist to answer ONE question: does this element have a
 * block inside? If so, it is not a text leaf, and descending into it is mandatory: see the `default` of `walk`.
 */
const BLOCO_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "hr",
  "ul",
  "ol",
  "li",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "figure",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
]);

const LISTA_TAGS = new Set(["ul", "ol"]);

function temBlocoDentro(el: HTMLElement): boolean {
  for (const filho of Array.from(el.children)) {
    if (BLOCO_TAGS.has(filho.tagName.toLowerCase())) return true;
  }
  return false;
}

/**
 * Reads the editable document back into blocks. Tolerant on purpose: contentEditable and "pasting from outside"
 * produce markup we never generate (div, span, b, i, font…), and losing someone's text because of an unexpected tag
 * would be unforgivable. An unknown tag becomes a paragraph; unknown formatting becomes plain text.
 *
 * NESTING (fixed 2026-08-18). This function read blocks ONLY at the first level: any block inside another fell into
 * `readInlines`, which joins text node after text node WITHOUT A SEPARATOR. Two lines became one:
 * `<div><p>a</p><p>b</p></div>` saved `ab`. And nesting is not hypothetical: `range.insertNode()` with the cursor
 * inside a paragraph shoves `<h1>`, `<ul>` and `<p>` INSIDE it, which is what happens when pasting several lines at
 * once. The text looked right on screen and autosave already wrote the glued version; on reopening it had become a
 * run-on paragraph. In an app whose contract is never losing text, it was the worst defect on the screen.
 */
export function domToBlocks(root: HTMLElement): Block[] {
  const out: Block[] = [];

  const readInlines = (node: Node, ctx: Inline = { text: "" }, pular?: Set<string>): Inline[] => {
    const acc: Inline[] = [];
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        const text = child.textContent ?? "";
        if (text) acc.push({ ...ctx, text });
        return;
      }
      if (child.nodeType !== 1) return;
      const el = child as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (pular?.has(tag)) return; // whoever reads the <li> skips the sublist: it is a block, not item text
      if (tag === "br") {
        acc.push({ ...ctx, text: "\n" });
        return;
      }
      const next: Inline = { ...ctx };
      if (tag === "strong" || tag === "b") next.bold = true;
      if (tag === "em" || tag === "i") next.em = true;
      if (tag === "s" || tag === "del" || tag === "strike") next.strike = true;
      if (tag === "code") next.code = true;
      if (tag === "a") {
        const href = safeHref(el.getAttribute("href") ?? "");
        if (href) next.href = href;
      }
      acc.push(...readInlines(el, next, pular));
    });
    return acc;
  };

  /**
   * Joins neighboring pieces with the SAME formatting: contentEditable loves to slice a text into several nodes
   * when editing in the middle, and without this the markdown would come out `**a****b**`.
   */
  const merge = (list: Inline[]): Inline[] => {
    const m: Inline[] = [];
    for (const n of list) {
      const p = m[m.length - 1];
      if (
        p &&
        !!p.bold === !!n.bold &&
        !!p.em === !!n.em &&
        !!p.strike === !!n.strike &&
        !!p.code === !!n.code &&
        p.href === n.href
      ) {
        p.text += n.text;
      } else m.push({ ...n });
    }
    return m.filter((n) => n.text !== "");
  };

  const pushLeaf = (el: HTMLElement, kind: "p" | "h1" | "h2" | "h3" | "quote", pular?: Set<string>) => {
    const inlines = merge(readInlines(el, { text: "" }, pular));
    // a visually empty line is still a paragraph: it is the breathing room the person typed
    out.push({ kind, inlines: inlines.length ? inlines : [{ text: "" }] });
  };

  /**
   * A list and the sublists inside it. The block model has no LEVEL, so a sublist becomes its own items: the indent
   * step is lost, never the text. Reading the <li> while skipping sublists is what prevents their text from
   * sticking to the end of the parent item.
   */
  const pushList = (lista: HTMLElement, ordered: boolean) => {
    lista.querySelectorAll(":scope > li").forEach((node) => {
      const li = node as HTMLElement;
      const mark = li.dataset.task;
      out.push({
        kind: "li",
        ordered,
        task: mark !== undefined,
        checked: mark === "x",
        inlines: merge(readInlines(li, { text: "" }, LISTA_TAGS)),
      });
      li.querySelectorAll(":scope > ul, :scope > ol").forEach((sub) => {
        const subEl = sub as HTMLElement;
        pushList(subEl, subEl.tagName.toLowerCase() === "ol");
      });
    });
  };

  const walk = (parent: Node) => {
    parent.childNodes.forEach((node) => {
      if (node.nodeType === 3) {
        const text = node.textContent ?? "";
        if (text.trim()) out.push({ kind: "p", inlines: [{ text }] });
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as HTMLElement;
      if (el.dataset.pageRef) {
        out.push({ kind: "page", pageId: el.dataset.pageRef });
        return;
      }
      if (el.dataset.imageRef) {
        out.push({ kind: "image", imageId: el.dataset.imageRef });
        return;
      }
      switch (el.tagName.toLowerCase()) {
        case "h1":
          pushLeaf(el, "h1");
          break;
        case "h2":
          pushLeaf(el, "h2");
          break;
        case "h3":
          pushLeaf(el, "h3");
          break;
        case "blockquote": {
          // `formatBlock("blockquote")` produces <blockquote><p>a</p><p>b</p></blockquote>: without descending
          // here, "a" and "b" came out glued on a single line.
          if (!temBlocoDentro(el)) {
            pushLeaf(el, "quote");
            break;
          }
          el.childNodes.forEach((f) => {
            if (f.nodeType === 3) {
              const txt = f.textContent ?? "";
              if (txt.trim()) out.push({ kind: "quote", inlines: [{ text: txt }] });
              return;
            }
            if (f.nodeType !== 1) return;
            const filho = f as HTMLElement;
            const tf = filho.tagName.toLowerCase();
            if (tf === "ul") pushList(filho, false);
            else if (tf === "ol") pushList(filho, true);
            else pushLeaf(filho, "quote", LISTA_TAGS);
          });
          break;
        }
        case "hr":
          out.push({ kind: "hr" });
          break;
        case "pre":
          out.push({ kind: "code", text: el.textContent ?? "" });
          break;
        case "ul":
          pushList(el, false);
          break;
        case "ol":
          pushList(el, true);
          break;
        default:
          // The nesting fix lives HERE (see the function header): an element with a BLOCK inside is not a text
          // leaf. Treating it as a leaf concatenated the content of all inner blocks with no separator.
          if (temBlocoDentro(el)) walk(el);
          else pushLeaf(el, "p");
      }
    });
  };

  walk(root);
  return out;
}

/** The two ends together: this is what the editor calls when saving. */
export const domToMd = (root: HTMLElement): string => blocksToMd(domToBlocks(root));

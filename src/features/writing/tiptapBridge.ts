// src/features/writing/tiptapBridge.ts: the Phase 1 bridge: Block[] ↔ Tiptap document.
//
// WHY THIS EXISTS: the Notebook stores markdown (encryption, sharing and search expect a string), but Phase 0
// showed the price of editing markdown with `execCommand`/contentEditable: four classes of bugs (title that would
// not format, quote that only added, wrong Ctrl+Z, pasted text sticking together) came from the SAME place: the
// browser decides the structure, and we chase fixes case by case. Tiptap solves this by inverting who is in charge:
// the SCHEMA decides what is valid structure, and whatever is not simply does not get in.
//
// This module is the PURE boundary (no DOM, no React, no EditorView) between the `Block[]` that `richtext.ts`
// already reads/writes from markdown and the JSON Tiptap edits. The full save path becomes: markdown → Block[]
// (mdToBlocks, already exists) → Tiptap doc (here) … editing … Tiptap doc → Block[] (here) → markdown (blocksToMd,
// already exists). NO new markdown dialect: blocksToMd remains the single truth of how the body is serialized.
//
// The difference that matters: `domToBlocks` (Phase 0) needed a recursive `walk` function to avoid confusing a
// nested block with loose text, because contentEditable lets ANY structure happen. Here, reading `doc.content` is
// just traversing: the schema (tiptapSchema.ts) already guaranteed, when building the document, that blockquote
// only has paragraphs inside, that taskItem has `checked` as a boolean, etc. "Invalid structure impossible" is not
// a slogan: it is prosemirror-model's `nodeFromJSON` throwing before it even gets here.

import type { JSONContent } from "@tiptap/core";
import { domToBlocks, type Block, type Inline } from "./richtext";

// --- Block[] → Tiptap doc

function inlineToJSONs(n: Inline): JSONContent[] {
  if (!n.text) return [];
  const marks: { type: string; attrs?: Record<string, unknown> }[] = [];
  if (n.bold) marks.push({ type: "bold" });
  if (n.em) marks.push({ type: "italic" });
  if (n.strike) marks.push({ type: "strike" });
  if (n.code) marks.push({ type: "code" });
  if (n.href) marks.push({ type: "link", attrs: { href: n.href } });

  // `\n` inside an Inline (the <br> round trip on the DOM side) becomes hardBreak: plain text with \n is not how
  // Tiptap represents a line break, and a round trip would lose the break.
  const partes = n.text.split("\n");
  const out: JSONContent[] = [];
  partes.forEach((parte, i) => {
    if (i > 0) out.push({ type: "hardBreak" });
    if (parte) out.push(marks.length ? { type: "text", text: parte, marks } : { type: "text", text: parte });
  });
  return out;
}

const inlinesToJSON = (inlines: Inline[]): JSONContent[] => inlines.flatMap(inlineToJSONs);

function paragraphJSON(inlines: Inline[]): JSONContent {
  const content = inlinesToJSON(inlines);
  return content.length ? { type: "paragraph", content } : { type: "paragraph" };
}

const HEADING_LEVEL: Record<"h1" | "h2" | "h3", 1 | 2 | 3> = { h1: 1, h2: 2, h3: 3 };

/**
 * Builds the Tiptap document from the FLAT blocks `mdToBlocks` produces. Blocks of the same group (quote followed
 * by quote, list item followed by the same type of item: the same criterion `glued()` uses in `blocksToMd` to
 * decide spacing) become ONE nested node: it is the exact inverse of what `tiptapDocToBlocks` does on the way back.
 */
export function blocksToTiptapDoc(blocks: Block[]): JSONContent {
  const content: JSONContent[] = [];
  let i = 0;

  while (i < blocks.length) {
    const b = blocks[i]!;

    if (b.kind === "quote") {
      // "quote" is NOT its own discriminated member of `Block`: it shares the same {kind:
      // "p"|"h1"|"h2"|"h3"|"quote"; inlines} shape with p/h1/h2/h3, so `Extract` does not isolate it alone (gives
      // `never`). Only `inlines` matters here.
      const grupo: { inlines: Inline[] }[] = [];
      while (i < blocks.length && blocks[i]!.kind === "quote") {
        grupo.push(blocks[i] as { inlines: Inline[] });
        i++;
      }
      content.push({ type: "blockquote", content: grupo.map((g) => paragraphJSON(g.inlines)) });
      continue;
    }

    if (b.kind === "li") {
      const chave = `${b.ordered}:${b.task}`;
      const grupo: Extract<Block, { kind: "li" }>[] = [];
      while (i < blocks.length) {
        const cur = blocks[i]!;
        if (cur.kind !== "li" || `${cur.ordered}:${cur.task}` !== chave) break;
        grupo.push(cur);
        i++;
      }
      if (b.task) {
        content.push({
          type: "taskList",
          content: grupo.map((g) => ({
            type: "taskItem",
            attrs: { checked: g.checked },
            content: [paragraphJSON(g.inlines)],
          })),
        });
      } else {
        content.push({
          type: b.ordered ? "orderedList" : "bulletList",
          content: grupo.map((g) => ({ type: "listItem", content: [paragraphJSON(g.inlines)] })),
        });
      }
      continue;
    }

    if (b.kind === "code") {
      content.push(b.text ? { type: "codeBlock", content: [{ type: "text", text: b.text }] } : { type: "codeBlock" });
      i++;
      continue;
    }
    if (b.kind === "hr") {
      content.push({ type: "horizontalRule" });
      i++;
      continue;
    }
    if (b.kind === "page") {
      content.push({ type: "pageReference", attrs: { pageId: b.pageId } });
      i++;
      continue;
    }
    if (b.kind === "image") {
      content.push({ type: "noteImage", attrs: { imageId: b.imageId } });
      i++;
      continue;
    }
    if (b.kind === "h1" || b.kind === "h2" || b.kind === "h3") {
      const inlineContent = inlinesToJSON(b.inlines);
      content.push({
        type: "heading",
        attrs: { level: HEADING_LEVEL[b.kind] },
        ...(inlineContent.length ? { content: inlineContent } : {}),
      });
      i++;
      continue;
    }
    // "p"
    content.push(paragraphJSON(b.inlines));
    i++;
  }

  // a document with no block at all is not valid for the schema (doc: "block+"): same rule `blocksToDom` already
  // follows on the DOM side for a blank page.
  if (!content.length) content.push({ type: "paragraph" });
  return { type: "doc", content };
}

/**
 * Converts the clipboard HTML slice into nodes of our schema. The auxiliary document is never attached to the page:
 * styles, scripts and attributes of the source app stay behind; `domToBlocks` preserves only headings, lists,
 * quotes and marks accepted by the Notebook.
 */
export function clipboardHtmlToTiptapDoc(html: string, ownerDocument: Document): JSONContent {
  const Parser = ownerDocument.defaultView?.DOMParser;
  if (!Parser) return blocksToTiptapDoc([]);
  const parsed = new Parser().parseFromString(html, "text/html");
  return blocksToTiptapDoc(domToBlocks(parsed.body));
}

// --- Tiptap doc → Block[]

function jsonInlinesRaw(nodes: JSONContent[] | undefined): Inline[] {
  const out: Inline[] = [];
  (nodes ?? []).forEach((n) => {
    if (n.type === "hardBreak") {
      out.push({ text: "\n" });
      return;
    }
    if (n.type !== "text") return; // a block node inside inline content should not exist: the schema blocks it
    const marks = n.marks ?? [];
    const tem = (t: string) => marks.some((m) => m.type === t);
    const link = marks.find((m) => m.type === "link");
    const inline: Inline = { text: n.text ?? "" };
    if (tem("bold")) inline.bold = true;
    if (tem("italic")) inline.em = true;
    if (tem("strike")) inline.strike = true;
    if (tem("code")) inline.code = true;
    if (link?.attrs?.href) inline.href = String(link.attrs.href);
    out.push(inline);
  });
  return out;
}

/**
 * Joins neighboring pieces with the SAME formatting: the same problem `domToBlocks` solves: editing in the middle
 * of a stretch can slice a text into several nodes, and without this the markdown would come out `**a****b**`. It
 * matters less here (Tiptap tends to keep nodes already merged), but a doc that came from outside (paste, old
 * version) may not arrive that way.
 */
function mergeInlines(list: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of list) {
    const p = out[out.length - 1];
    if (
      p &&
      !!p.bold === !!n.bold &&
      !!p.em === !!n.em &&
      !!p.strike === !!n.strike &&
      !!p.code === !!n.code &&
      p.href === n.href
    ) {
      p.text += n.text;
    } else out.push({ ...n });
  }
  return out.filter((n) => n.text !== "");
}

function readLeafInlines(node: JSONContent): Inline[] {
  const merged = mergeInlines(jsonInlinesRaw(node.content));
  return merged.length ? merged : [{ text: "" }]; // an empty block IS information (the breathing room the person left)
}

interface ListBase {
  ordered: boolean;
  task: boolean;
}

/**
 * Reads the Tiptap document back into `Block[]`: the format `blocksToMd` already knows how to serialize to markdown
 * without changing a line.
 */
export function tiptapDocToBlocks(doc: JSONContent): Block[] {
  const out: Block[] = [];

  /**
   * Reads a `listItem`/`taskItem`.
   *
   * The schema allows MORE inside an item than the flat `Block` can describe: `listItem` is `"paragraph block*"`
   * and `taskItem` is `"paragraph+"`. That is, an item can have a second paragraph, a quote, a code block, and it
   * really does: pasting several lines with the cursor inside an item produces exactly that.
   *
   * THIS HAS BEEN TEXT LOSS BEFORE (found in QA on 2026-08-18, before merge): the previous version read only the
   * FIRST paragraph and the sublists, and silently discarded the rest. On screen the three pasted paragraphs
   * appeared; autosave wrote `- item` and nothing else, and on reopening they were gone. It is the same defect
   * Phase 0 existed to kill (screen and data diverging), now coming from the new side.
   *
   * Rule: NOTHING is discarded. An extra paragraph stays in the list, as a sibling item (which is what Notion does
   * when pasting several lines into an item, and what preserves reading). Any other block (sublist, quote, code)
   * goes through the SAME dispatch as the top level. The indentation step is lost (the flat `Block` has no level,
   * same Phase 0 decision in `domToBlocks`), never the text.
   */
  const readListItem = (li: JSONContent, base: ListBase, checked: boolean) => {
    const filhos = li.content ?? [];
    const primeiro = filhos[0];
    const inlines = primeiro && primeiro.type === "paragraph" ? readLeafInlines(primeiro) : [{ text: "" }];
    out.push({ kind: "li", ordered: base.ordered, task: base.task, checked, inlines });

    filhos.slice(1).forEach((filho) => {
      if (filho.type === "paragraph") {
        // stays IN the list (sibling item): becomes `- text`, not a loose paragraph that would break the list in
        // two. An extra task item is born open: "done" belongs to the original item.
        out.push({
          kind: "li",
          ordered: base.ordered,
          task: base.task,
          checked: false,
          inlines: readLeafInlines(filho),
        });
        return;
      }
      emitBlock(filho);
    });
  };

  const emitBlock = (node: JSONContent) => {
    switch (node.type) {
      case "paragraph":
        out.push({ kind: "p", inlines: readLeafInlines(node) });
        return;
      case "heading": {
        const nivel = Number(node.attrs?.level ?? 1);
        const kind = nivel === 1 ? "h1" : nivel === 2 ? "h2" : "h3";
        out.push({ kind, inlines: readLeafInlines(node) });
        return;
      }
      case "blockquote":
        (node.content ?? []).forEach((filho) => {
          if (filho.type === "paragraph") {
            out.push({ kind: "quote", inlines: readLeafInlines(filho) });
            return;
          }
          emitBlock(filho); // non-paragraph block inside a quote: leaves the quote, but it LEAVES (does not vanish)
        });
        return;
      case "bulletList":
        (node.content ?? []).forEach((li) => readListItem(li, { ordered: false, task: false }, false));
        return;
      case "orderedList":
        (node.content ?? []).forEach((li) => readListItem(li, { ordered: true, task: false }, false));
        return;
      case "taskList":
        (node.content ?? []).forEach((li) => readListItem(li, { ordered: false, task: true }, !!li.attrs?.checked));
        return;
      case "codeBlock":
        out.push({ kind: "code", text: (node.content ?? []).map((t) => t.text ?? "").join("") });
        return;
      case "horizontalRule":
        out.push({ kind: "hr" });
        return;
      case "noteImage": {
        const imageId = String(node.attrs?.imageId ?? "");
        if (imageId) out.push({ kind: "image", imageId });
        return;
      }
      case "pageReference": {
        const pageId = String(node.attrs?.pageId ?? "");
        // An old document or external paste cannot fabricate a reference with no destination. Ignoring the invalid
        // node preserves all known blocks around it.
        if (pageId) out.push({ kind: "page", pageId });
        return;
      }
      default:
        // A type the schema does not know does not get here. But if it ever does (new extension, document from
        // another version), the text inside is NOT lost: it becomes a paragraph.
        if (node.content?.length) out.push({ kind: "p", inlines: readLeafInlines(node) });
        return;
    }
  };

  (doc.content ?? []).forEach(emitBlock);
  return out;
}

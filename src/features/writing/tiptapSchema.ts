// src/features/writing/tiptapSchema.ts: the Notebook schema. The only place in the app that builds the list of
// Tiptap extensions, so that `tiptapBridge.ts` (pure) and `Editor` use exactly the SAME schema: diverging the two
// would reintroduce the problem the engine switch exists to kill: structure that passes on one side and breaks on
// the other.
//
// Each node/mark here has a 1:1 correspondence with a `kind`/field of `richtext.ts` (Block/Inline). Nothing more:
// Underline, for example, StarterKit turns on by default and our model does not have it: turned off on purpose,
// otherwise the schema would accept a mark the bridge cannot save.

import { getSchema, mergeAttributes, Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { PAGE_GLYPH_PATHS } from "./PageGlyph";

/**
 * A shortcut to another page of the Notebook itself. The saved content stores only the ID: the label is resolved by
 * the screen that opened the Notebook, so renaming the child does not require rewriting every parent.
 */
export const PageReference = Node.create({
  name: "pageReference",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      pageId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-page-ref") ?? "",
        renderHTML: (attributes) => ({ "data-page-ref": attributes.pageId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-page-ref]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        class: "wr-page-ref",
        "data-page-ref-block": "true",
        contenteditable: "false",
        role: "button",
        tabindex: "0",
      }),
      [
        "span",
        { class: "wr-page-ref-icon", "aria-hidden": "true" },
        [
          "http://www.w3.org/2000/svg svg",
          {
            width: "14",
            height: "14",
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          ...PAGE_GLYPH_PATHS.map((d) => ["path", { d }]),
        ],
      ],
      ["span", { class: "wr-page-ref-label" }, "Página"],
    ];
  },
});

/**
 * Private Notebook image (CONTRACTS §20): the document stores only the id; the image comes from the Worker, with
 * the page's access. No arbitrary `src`: pasting an external image does not create this node.
 */
export const NoteImage = Node.create({
  name: "noteImage",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      imageId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-image-ref") ?? "",
        renderHTML: (attributes) => ({ "data-image-ref": attributes.imageId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "img[data-image-ref]" }];
  },
  renderHTML({ HTMLAttributes, node }) {
    const id = String(node.attrs.imageId ?? "");
    return [
      "img",
      mergeAttributes(HTMLAttributes, {
        class: "wr-image",
        src: `/api/writing/images/${encodeURIComponent(id)}`,
        alt: "",
        loading: "lazy",
      }),
    ];
  },
});

export const TIPTAP_EXTENSIONS = [
  StarterKit.configure({
    underline: false, // no counterpart in Inline (bold/em/strike/code/href): do not invent capability
    heading: { levels: [1, 2, 3] }, // mdToBlocks only understands #/##/### (CONTRACTS: 3 levels)
    link: {
      openOnClick: false, // navigation is a UI decision, not the schema's
      autolink: false, // autolink would duplicate the bare URL rule that already lives in richtext.ts
      defaultProtocol: "https",
    },
    // StarterKit v3 turns this on by default: if the document ends in a heading, list, quote or code block, it
    // WRITES an empty paragraph at the end as soon as the surface receives focus. The intention is good (a place to
    // click and keep writing), but the measured effect is bad: (1) it is a behavior change nobody asked for: today,
    // in production, opening a page and clicking it does not change a comma of the text; (2) the paragraph is a
    // real EDIT, so autosave writes and `updated_at` goes up: the page starts appearing at the top of "recently
    // edited" (the Notebook search and the Areas shelf) for having only been READ. An app lying about what the
    // person did is worse than lacking the shortcut. If "click below to continue" is wanted, it is a UI decision:
    // it comes in through the Phase 2 door, judged on screen.
    trailingNode: false,
  }),
  TaskList,
  TaskItem.configure({ nested: false }), // our Block "li" has no level: see tiptapBridge.ts
  PageReference,
  NoteImage,
];

/**
 * Pure schema (prosemirror-model), without EditorView and without DOM, which allows validating structure in a plain
 * Node test, without happy-dom.
 */
export const tiptapSchema = getSchema(TIPTAP_EXTENSIONS);

/**
 * The real validation. MEASURED TRAP: `schema.nodeFromJSON(json)` alone does NOT validate the node's content
 * expression: it only rebuilds the tree from the JSON, quietly accepting a `<blockquote>` with loose TEXT inside
 * (without `<paragraph>`), which the schema declares as `block+`. What validates is `.check()`, called separately.
 * Without this helper, writing `nodeFromJSON(doc)` in a `try/catch` "proves" the schema accepted a structure it
 * actually never examined: that is what happened in the first version of this bridge's test: 57 green cases that
 * proved nothing about structure, only about JSON parsing.
 */
export function parseAndValidate(doc: unknown) {
  const node = tiptapSchema.nodeFromJSON(doc);
  node.check(); // throws Error if any node does not match the schema's content expression
  return node;
}

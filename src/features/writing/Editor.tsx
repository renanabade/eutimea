// src/features/writing/Editor.tsx: the writing surface.
//
// There is NO "edit mode" and "read mode". No decent editor has that (Word, Docs, Notion, Bear, Craft): in all of
// them you click on the text and write, and the formatting appears right there, formatted.
//
// PHASE 1 (2026-08-18): switched from contentEditable+execCommand to Tiptap/ProseMirror. Phase 0 fixed four classes
// of bugs (title that would not format, quote that only added, wrong Ctrl+Z, pasted text sticking together) and
// they all came from the SAME place: with execCommand, the BROWSER decides what structure the DOM will have (a
// `<div>` instead of `<p>` when leaving a heading; a `<p>` nested inside another `<p>` when pasting; a `<li>`
// without the attribute we expected), and we were chasing fixes case by case. With Tiptap the SCHEMA
// (tiptapSchema.ts) decides what is valid structure, and anything else simply does not get in. Enter in a list, Tab
// to indent, clicking the task checkbox, Ctrl+B/Ctrl+I, "# "/"- "/"> " at the start of a line: all of that comes
// free from the extensions (StarterKit + TaskList/TaskItem), without a line of ours. The code left here is only
// what IS product (the paste that interprets markdown on purpose, the bubble).
//
// The `body` is still markdown: the bridge is markdown → Block[] (richtext.ts, already existed) → Tiptap doc
// (tiptapBridge.ts) and back. NO new dialect: blocksToMd/mdToBlocks remain the single truth of how text becomes a
// string. Encryption, sharing and search do not change.
//
// NO PERMANENT TOOLBAR (2026-08-15, kept). Formatting shows up in two ways, both only when someone needs it:
//   1. SELECTED text → a bubble appears stuck to the selection and disappears when it does.
//   2. TYPED the shortcut at the start of a line → "# ", "- ", "[] ", "> " and "1. " turn into the block
//      immediately.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useEditor, EditorContent, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Fragment, Slice } from "@tiptap/pm/model";
import Placeholder from "@tiptap/extension-placeholder";
import { mdToBlocks, blocksToMd } from "./richtext";
import { blocksToTiptapDoc, clipboardHtmlToTiptapDoc, tiptapDocToBlocks } from "./tiptapBridge";
import { TIPTAP_EXTENSIONS } from "./tiptapSchema";
import { PageGlyph } from "./PageGlyph";
import type { JSONContent } from "@tiptap/core";

export function Editor({
  markdown,
  onChange,
  placeholder,
  readOnly = false,
  ariaLabel,
  editorRef,
  onCreatePage,
  onOpenPage,
  pageTitles = {},
  onUploadImage,
}: {
  markdown: string;
  onChange: (md: string) => void;
  placeholder: string;
  readOnly?: boolean;
  ariaLabel: string;
  editorRef?: { current: HTMLElement | null };
  /**
   * Creates a child of the page that contains this editor. The block insertion stays here because only ProseMirror
   * knows the exact cursor position.
   */
  onCreatePage?: () => Promise<{ id: string }>;
  onOpenPage?: (id: string) => void;
  /** The saved reference holds only the id; the label comes from the current tree and follows renames. */
  pageTitles?: Record<string, string>;
  /** Uploads a private image to the page and returns the id that goes in the body (CONTRACTS §20). */
  onUploadImage?: (file: File) => Promise<{ id: string }>;
}) {
  const { t } = useTranslation();
  // The markdown THIS editor last generated. While the person types, the parent returns the same text back as a
  // prop; without this guard we would rebuild the document on every keystroke and the cursor would jump to the
  // start: the same classic "controlled component" bug that existed with contentEditable, except here `setContent`
  // would be the victim.
  const mine = useRef(markdown);
  // Set by Ctrl/Cmd+Shift+V on keydown, read and cleared by handlePaste right after: both events belong to the SAME
  // paste gesture, so it does not need to survive beyond that.
  const plainPasteRef = useRef(false);
  // The editor is created ONCE (deps `[]` in the useEditor below): recreating it on every prop change would throw
  // away cursor, selection and undo history on every title keystroke. But two props DO change during its life:
  // `ariaLabel` follows the title the person is typing, and `placeholder` changes when the language is switched.
  // Without these refs they would freeze at the mount value (regression: they used to be ordinary React props that
  // updated by themselves). Read through closure, always the current value.
  const ariaLabelRef = useRef(ariaLabel);
  ariaLabelRef.current = ariaLabel;
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const createPageRef = useRef(onCreatePage);
  createPageRef.current = onCreatePage;
  const openPageRef = useRef(onOpenPage);
  openPageRef.current = onOpenPage;
  const [slashMenu, setSlashMenu] = useState<{ from: number; to: number; left: number; top: number } | null>(null);
  const [slashCreating, setSlashCreating] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [slashError, setSlashError] = useState("");
  const slashMenuRef = useRef<typeof slashMenu>(null);
  slashMenuRef.current = slashMenu;
  const menuRef = useRef<HTMLDivElement>(null);
  const showSlashMenuRef = useRef<
    ((from: number, to: number, coords: { left: number; top: number; bottom: number }) => void) | null
  >(null);
  const closeSlashMenuRef = useRef<(() => void) | null>(null);
  showSlashMenuRef.current = (from, to, coords) => {
    const menuWidth = Math.min(288, window.innerWidth - 32);
    const menuHeight = 252;
    const left = Math.max(16, Math.min(coords.left, window.innerWidth - menuWidth - 16));
    const below = coords.bottom + 6;
    const top = Math.max(16, below + menuHeight > window.innerHeight ? coords.top - menuHeight - 6 : below);
    setSlashError("");
    setSlashMenu({ from, to, left, top });
  };
  closeSlashMenuRef.current = () => setSlashMenu(null);

  const editor = useEditor(
    {
      extensions: [
        ...TIPTAP_EXTENSIONS,
        // `showOnlyCurrent` (the extension's default): shows only in the block where the CURSOR is, if it is empty,
        // not in every empty <p> of the document. "Write here" repeated on three blank lines would be noise, not
        // help. A function, not a string: that way the text follows a language switch without recreating the editor
        // (see placeholderRef).
        Placeholder.configure({ placeholder: () => placeholderRef.current, showOnlyWhenEditable: true }),
      ],
      content: blocksToTiptapDoc(mdToBlocks(markdown)),
      editable: !readOnly,
      editorProps: {
        attributes: {
          class: `wr-doc${readOnly ? " wr-doc-static" : ""}`,
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": ariaLabel,
          spellcheck: "true",
        },
        // Ctrl/Cmd+Shift+V: "paste without formatting" (the same shortcut as Docs/Sheets). Does NOT consume the
        // event (`return false`): it lets the browser paste its normal way, and the `handlePaste` below (which
        // already intercepts EVERY paste) uses this flag to decide whether to interpret "**"/"#"/"-" as markup or
        // treat it as raw text. Intercepting here and reading `navigator.clipboard.readText()` would require a
        // separate clipboard permission; letting the native event proceed avoids that.
        handleKeyDown: (_view, event) => {
          const mod = event.metaKey || event.ctrlKey;
          if (mod && event.shiftKey && event.key.toLowerCase() === "v") plainPasteRef.current = true;
          if (event.key === "Escape" && slashMenuRef.current) {
            closeSlashMenuRef.current?.();
            return true;
          }
          const ref = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-page-ref]");
          if (ref && (event.key === "Enter" || event.key === " ")) {
            const pageId = ref.dataset.pageRef;
            if (pageId) openPageRef.current?.(pageId);
            return true;
          }
          return false;
        },
        // A regular paste prioritizes the clipboard's STRUCTURAL HTML: that is how Notion/Docs say something is a
        // heading or a list. The converter accepts only the Notebook schema and discards font, color, scripts and
        // attributes of the source app. Without HTML, the text goes through the markdown parser. Ctrl/Cmd+Shift+V
        // remains literal. A single paragraph block becomes only inline nodes so it can continue the current line;
        // multiple blocks land as siblings.
        handlePaste: (view, event) => {
          // The flag is cleared HERE, before any exit: Ctrl+Shift+V sets it on keydown, and if the paste brings no
          // text (empty clipboard, image only) an early return would leave it set: the NEXT ordinary Ctrl+V,
          // minutes later, would come without formatting for no reason.
          const plain = plainPasteRef.current;
          plainPasteRef.current = false;

          const text = event.clipboardData?.getData("text/plain");
          if (!text) return false;
          event.preventDefault();

          const html = plain ? "" : (event.clipboardData?.getData("text/html") ?? "");
          const doc = plain
            ? plainTextTiptapDoc(text)
            : html
              ? clipboardHtmlToTiptapDoc(html, view.dom.ownerDocument)
              : blocksToTiptapDoc(mdToBlocks(text));
          const nodes = doc.content ?? [];
          const soUmParagrafo = nodes.length === 1 && nodes[0]!.type === "paragraph";
          const jsonParaInserir = soUmParagrafo ? (nodes[0]!.content ?? []) : nodes;
          if (!jsonParaInserir.length) return true; // pasted blank: does nothing, but the event was handled

          const fragment = Fragment.fromJSON(view.state.schema, jsonParaInserir);
          const tr = view.state.tr.replaceSelection(new Slice(fragment, 0, 0));
          view.dispatch(tr.scrollIntoView());
          return true;
        },
      },
      onUpdate: ({ editor: ed }) => {
        // ProseMirror's `handleTextInput` is not fired by all mobile keyboards and composition methods. Detecting
        // the line right after the transaction covers physical keyboard, virtual keyboard and browser automation.
        // The `/` stays visible as in Notion and the chosen command replaces it.
        const selection = ed.state.selection;
        const parent = selection.$from.parent;
        if (parent.type.name === "paragraph" && parent.textContent === "/" && selection.$from.parentOffset === 1) {
          const to = selection.from;
          showSlashMenuRef.current?.(to - 1, to, ed.view.coordsAtPos(to));
        } else if (slashMenuRef.current) {
          closeSlashMenuRef.current?.();
        }
        const md = blocksToMd(tiptapDocToBlocks(ed.getJSON()));
        // Not every ProseMirror transaction is a TEXT edit: an extension that adjusts structure (the
        // `trailingNode`, already disabled; a future one) fires `onUpdate` without changing a letter. Notifying the
        // parent anyway would schedule a save and `updated_at` would go up: the page would appear under "recently
        // edited" without anyone having written anything. If the markdown is the same, there was no edit, and the
        // guard applies to the future too, not just the case already fixed.
        if (md === mine.current) return;
        mine.current = md;
        onChange(md);
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [],
  ); // extensions and handlers are fixed per instance; markdown/readOnly come in via the effects below

  // (re)mounts the document only when the markdown comes FROM OUTSIDE (switched page, arrived from the server):
  // same guard as before, now comparing against `mine.current`.
  useEffect(() => {
    if (!editor || markdown === mine.current) return;
    mine.current = markdown;
    editor.commands.setContent(blocksToTiptapDoc(mdToBlocks(markdown)), { emitUpdate: false });
  }, [markdown, editor]);

  // The second argument (`emitUpdate`) is `true` by default in Tiptap, and this effect runs on MOUNT. Without the
  // `false`, opening a page fired an `onUpdate` with nobody having typed: autosave wrote, `updated_at` went up and
  // the page jumped to the top of recents just for having been READ. Changing who can edit does not change the
  // document; it must never count as an edit.
  useEffect(() => {
    editor?.setEditable(!readOnly, false);
  }, [readOnly, editor]);

  // The surface's accessible name is the page TITLE, and it changes while the person types. Written directly on the
  // node (not via `setOptions`) because it is a DOM attribute, not document state: that way it does not cost a
  // ProseMirror transaction on every title keystroke.
  useEffect(() => {
    editor?.view.dom.setAttribute("aria-label", ariaLabel);
  }, [ariaLabel, editor]);

  // The saved node does not carry the title, only the id. Updating this piece of DOM is local presentation, with no
  // transaction and no autosave: renaming a child already updates the block in the open parent. Also on every
  // update: a recreated block (undo, paste, insert) is born with the schema's fixed label and needs the title and
  // language again.
  useEffect(() => {
    if (!editor) return;
    const label = () =>
      editor.view.dom.querySelectorAll<HTMLElement>("[data-page-ref]").forEach((node) => {
        const title = pageTitles[node.dataset.pageRef ?? ""];
        const text = node.querySelector<HTMLElement>(".wr-page-ref-label");
        if (text) text.textContent = title?.trim() || t("writing.untitled");
        node.setAttribute("aria-label", title?.trim() || t("writing.untitled"));
      });
    label();
    editor.on("update", label);
    return () => {
      editor.off("update", label);
    };
  }, [editor, pageTitles, t]);

  useEffect(() => {
    if (slashMenu) menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [slashMenu]);

  // The title uses Enter as a shortcut to move into the body. Exposing the real node keeps focus in the ProseMirror
  // editor, without depending on a global selector or a second editable surface.
  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = editor?.view.dom ?? null;
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef]);

  // State of the marks at the cursor position, so the bubble shows what is already on. Only this (and not reading
  // state on every render) is what makes the bubble react: `useEditorState` subscribes to the editor's transactions
  // and only re-renders when the selector result really changes.
  const marks = useEditorState({
    editor,
    selector: ({ editor: ed }) =>
      ed
        ? {
            bold: ed.isActive("bold"),
            em: ed.isActive("italic"),
            strike: ed.isActive("strike"),
            h2: ed.isActive("heading", { level: 2 }),
            ul: ed.isActive("bulletList"),
            task: ed.isActive("taskList"),
            quote: ed.isActive("blockquote"),
          }
        : null,
  });

  if (!editor || !marks) return null;

  // Image: shrinks on the device, uploads to the page and takes the place of the '/' as a block with only the id.
  const insertImage = async (file: File) => {
    if (!editor || !slashMenu || !onUploadImage) return;
    const range = { from: slashMenu.from, to: slashMenu.to };
    setImageBusy(true);
    setSlashError("");
    try {
      const { id } = await onUploadImage(file);
      setSlashMenu(null);
      editor
        .chain()
        .focus()
        .insertContentAt(range, [{ type: "noteImage", attrs: { imageId: id } }, { type: "paragraph" }])
        .run();
    } catch (error) {
      setSlashError(
        t(
          error instanceof Error && error.message === "quota_exceeded"
            ? "writing.imageQuota"
            : error instanceof Error && error.message === "too_large"
              ? "writing.imageTooLarge"
              : "writing.notSaved",
        ),
      );
    } finally {
      setImageBusy(false);
    }
  };

  const insertPageReference = async () => {
    if (!slashMenu || !createPageRef.current || slashCreating) return;
    const range = { from: slashMenu.from, to: slashMenu.to };
    setSlashCreating(true);
    setSlashError("");
    try {
      const page = await createPageRef.current();
      setSlashMenu(null);
      // The block takes the line that received '/', and the following paragraph gives back a natural place to keep
      // writing. The page is created in the tree and in the parent in the same gesture.
      editor
        .chain()
        .focus()
        .insertContentAt(range, [{ type: "pageReference", attrs: { pageId: page.id } }, { type: "paragraph" }])
        .run();
    } catch {
      // The command and the menu stay in place: the person can try again without losing their spot.
      setSlashError(t("writing.notSaved"));
    } finally {
      setSlashCreating(false);
    }
  };

  const runSlashCommand = (command: () => void) => {
    if (!slashMenu) return;
    const range = { from: slashMenu.from, to: slashMenu.to };
    const position = range.from;
    setSlashMenu(null);
    editor.chain().focus().deleteRange(range).setTextSelection(position).run();
    command();
  };

  // Glyphs, not words: the bubble is the size of a sentence, not of a form. B/I/H are a universal convention
  // (Notion, Medium, Craft, Docs); list, task and quote become strokes.
  const TOOLS = [
    {
      id: "bold",
      on: marks.bold,
      label: t("writing.mdBold"),
      run: () => editor.chain().focus().toggleBold().run(),
      cls: "wr-bb-bold",
      glyph: "B",
    },
    {
      id: "em",
      on: marks.em,
      label: t("writing.mdItalic"),
      run: () => editor.chain().focus().toggleItalic().run(),
      cls: "wr-bb-em",
      glyph: "I",
    },
    {
      id: "strike",
      on: marks.strike,
      label: t("writing.mdStrike"),
      run: () => editor.chain().focus().toggleStrike().run(),
      cls: "wr-bb-strike",
      glyph: "S",
    },
    {
      id: "h2",
      on: marks.h2,
      label: t("writing.mdHeading"),
      run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
      cls: "wr-bb-h",
      glyph: "H",
    },
    {
      id: "ul",
      on: marks.ul,
      label: t("writing.mdList"),
      run: () => editor.chain().focus().toggleBulletList().run(),
      cls: "",
      glyph: <IconList />,
    },
    {
      id: "task",
      on: marks.task,
      label: t("writing.mdTask"),
      run: () => editor.chain().focus().toggleTaskList().run(),
      cls: "",
      glyph: <IconTask />,
    },
    {
      id: "quote",
      on: marks.quote,
      label: t("writing.mdQuote"),
      run: () => editor.chain().focus().toggleBlockquote().run(),
      cls: "",
      glyph: <IconQuote />,
    },
  ];

  return (
    <div
      className="wr-doc-wrap"
      onClick={(event) => {
        const ref = (event.target as HTMLElement).closest<HTMLElement>("[data-page-ref]");
        const pageId = ref?.dataset.pageRef;
        if (!pageId) return;
        event.preventDefault();
        openPageRef.current?.(pageId);
      }}
    >
      {!readOnly && (
        // BubbleMenu decides by itself when to appear (non-collapsed selection inside the editor) and where: it is
        // the same behavior as before, only the position and show/hide are resolved by the extension instead of a
        // hand-written `selectionchange` listener.
        // `shift` with slack: without the `padding`, in a selection at the start of a line on a phone the bubble
        // stops EXACTLY at x=0, stuck to the glass edge of the screen. It fits, but does not breathe, and the bar
        // for this screen is "comfortable at a glance". 8px is the same breathing room as the edges of the rest of
        // the app.
        <BubbleMenu
          editor={editor}
          className="wr-bubble"
          role="toolbar"
          aria-label={t("writing.toolbar")}
          options={{ shift: { padding: 8 }, flip: { padding: 8 } }}
        >
          {TOOLS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              className={`wr-bubble-btn ${tool.cls}`}
              aria-pressed={tool.on}
              title={tool.label}
              aria-label={tool.label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={tool.run}
            >
              {tool.glyph}
            </button>
          ))}
        </BubbleMenu>
      )}
      <EditorContent editor={editor} />
      {slashMenu && (
        <div
          ref={menuRef}
          className="wr-slash-menu"
          role="menu"
          aria-label={t("writing.slashMenu")}
          style={{ left: slashMenu.left, top: slashMenu.top }}
        >
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            disabled={slashCreating}
            onClick={() => {
              void insertPageReference();
            }}
          >
            <span className="wr-slash-icon" aria-hidden>
              <PageGlyph />
            </span>
            <span>
              <strong>{slashCreating ? t("writing.saving") : t("writing.slashPage")}</strong>
              <small>{t("writing.slashPageHint")}</small>
            </span>
          </button>
          {slashError && (
            <p className="wr-slash-error" role="alert">
              {slashError}
            </p>
          )}
          {onUploadImage && (
            <label className="wr-slash-item" role="menuitem" data-busy={imageBusy ? "1" : "0"}>
              <span className="wr-slash-icon" aria-hidden>
                ▣
              </span>
              <span>
                <strong>{imageBusy ? t("writing.saving") : t("writing.slashImage")}</strong>
                <small>{t("writing.slashImageHint")}</small>
              </span>
              <input
                type="file"
                accept="image/*"
                className="wr-file-input"
                disabled={imageBusy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void insertImage(file);
                }}
              />
            </label>
          )}
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleHeading({ level: 2 }).run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              H2
            </span>
            <span>{t("writing.slashHeading")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleBulletList().run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              ☷
            </span>
            <span>{t("writing.slashList")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleTaskList().run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              ☐
            </span>
            <span>{t("writing.slashTask")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleBlockquote().run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              ❝
            </span>
            <span>{t("writing.slashQuote")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/* Bubble glyphs: one stroke, currentColor, same family as the rest of the app (SourceIcon/PageGlyph). */
const svg = {
  width: 15,
  height: 15,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

function IconList() {
  return (
    <svg {...svg}>
      <path d="M6 4h7M6 8h7M6 12h7" />
      <circle cx="3" cy="4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3" cy="12" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

function IconTask() {
  return (
    <svg {...svg}>
      <rect x="2" y="3" width="10" height="10" rx="2.5" />
      <path d="m4.6 8 2 2 4-4.4" />
    </svg>
  );
}

function IconQuote() {
  return (
    <svg {...svg}>
      <path d="M3.5 3v10" strokeWidth={2} />
      <path d="M7 5h6M7 8.5h6M7 12h3.5" />
    </svg>
  );
}

/**
 * Ctrl/Cmd+Shift+V: pasted text becomes literal nodes, without going through `mdToBlocks`: "**"/"#"/"-" stay
 * punctuation, not markup. A blank line separates paragraphs; a single break inside one becomes hardBreak: the same
 * convention as the `plainTextFrag` that existed on the DOM side.
 */
function plainTextTiptapDoc(text: string): JSONContent {
  const paras = text.split(/\n{2,}/);
  const content: JSONContent[] = paras.map((para) => {
    const inline: JSONContent[] = [];
    para.split("\n").forEach((line, i) => {
      if (i > 0) inline.push({ type: "hardBreak" });
      if (line) inline.push({ type: "text", text: line });
    });
    return inline.length ? { type: "paragraph", content: inline } : { type: "paragraph" };
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

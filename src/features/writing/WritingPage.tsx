import { holdNotePull } from "@/lib/freshData";
import { FirstActionGuide, useFirstAction } from "@/features/onboarding/FirstActionGuide";
// src/features/writing/WritingPage.tsx: "Caderno": ONE tree on the left, the text on the right.
//
// FOLDER IS BACK (2026-10-07), as a container: `kind = "folder"` only changes the icon and the tap (opens and
// closes instead of opening text). The structure is still the same tree by parent_id, and a page with pages inside
// is still valid. Below, the history of why the old duality was dropped.
//
// THERE ARE NO MORE FOLDERS. There used to be `folder` and `page` as different things, with different icons and
// destinations: clicking one opened an index, the other opened text. The duality was not readable on screen (the
// difference was a tiny dot) and did not pay for its cost: a page with pages inside does the same job. Now
// everything is a page, the "+" on each row creates a page INSIDE it, and what distinguishes one row from another
// is whether it has children, told by the caret.
//
// The `kind` column remains in the database because of old rows; the screen DOES NOT READ IT ANYWHERE. It used to
// until 2026-08-15, so the tree lied: the caret, the recursion, the drop target, the "Move to…" destinations and
// the right panel itself asked `kind === "folder"`, so a page created inside another (the normal path today) did
// NOT APPEAR in the tree and clicking an old folder row opened nothing. The only question the screen asks now is
// "does it have children?".
//
// The column keeps one indentation step per level, a caret only on those with children, "+"/"⋯" always visible, and
// highlights the open row without a loose bar in the margin.
//
// Management lives ON THE OBJECT (Edit mode died across the whole app, 2026-07-25): ⋯ on each tree row with
// move/delete, and renaming is the title itself in the editor. Editor with immediate local checkpoint; 700ms
// debounce only for remote sending.

import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useSearch } from "@tanstack/react-router";
import { pushBackLayer } from "@/lib/backLayers";
import type { NotePage } from "@shared/types";
import { foldSimple } from "@shared/text";
import {
  useNotePages,
  useCreateNotePage,
  useUpdateNotePage,
  useNoteContentCheckpoint,
  useDeleteNotePage,
  useWritingConnection,
  marcarEditorAberto,
} from "@/lib/writing";
import { useCategories } from "@/lib/categories";
import { useAuth } from "@/lib/auth";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { api, ApiError } from "@/lib/api";
import { prepareNoteImage } from "./imageUpload";
import { useSaveOnExit } from "@/lib/saveOnExit";
import { useWritingPins } from "@/lib/writingPins";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { ObjectMenu } from "@/components/ObjectMenu";
import { countWords } from "./mdedit";
import { Editor } from "./Editor";
import { FolderGlyph, PageGlyph } from "./PageGlyph";
import { buildIndex, searchPages } from "./search";
import { NoteSharePanel } from "./NoteSharePanel";
import { WritingSyncStatus } from "./WritingRecovery";
import { shouldResumeWritingPage, shouldSeedWritingPage, subscribeWritingHome } from "./writingEntry";
import "./writing.css";
import styles from "./WritingPage.module.css";

// Ceiling of the page body (matches the zod max in updateNotePageSchema). Before, exceeding it made the save fail
// SILENTLY (only a tiny caption) and the text was lost when closing the tab. Now: maxLength on the textarea stops
// at the ceiling + visible counter + warning when close.
const NOTE_MAX = 100000;
const NOTE_WARN = 92000; // from here on, a prominent warning that the limit is near
const TITLE_MAX = 160;

/** The title is a single line in the tree and the breadcrumb: pasted line breaks become word separators. */
export function normalizeWritingTitle(value: string): string {
  return value.replace(/\r\n?|\n/g, " ");
}

/** Replaces the selection with the already normalized paste, without exceeding the title ceiling. */
export function insertWritingTitlePaste(
  value: string,
  start: number,
  end: number,
  pasted: string,
  max = TITLE_MAX,
): { value: string; cursor: number } {
  const safeStart = Math.max(0, Math.min(start, value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, value.length));
  const room = Math.max(0, max - (value.length - (safeEnd - safeStart)));
  const inserted = normalizeWritingTitle(pasted).slice(0, room);
  return {
    value: value.slice(0, safeStart) + inserted + value.slice(safeEnd),
    cursor: safeStart + inserted.length,
  };
}

// --- tree helpers (flat → current level / path) ---

/** Chain of folders from the root to `node` (inclusive). Anti-cycle guard: bad data does not freeze the UI. */
function chainOf(byId: Map<string, NotePage>, node: NotePage | null): NotePage[] {
  const chain: NotePage[] = [];
  const seen = new Set<string>();
  let cur: NotePage | null = node;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parent_id ? (byId.get(cur.parent_id) ?? null) : null;
  }
  return chain;
}

/** Possible "Move to…" destination. `id: null` = root (Notebook). */
interface MoveTarget {
  id: string | null;
  /** name already resolved (user data, or "Sem título") */
  label: string;
  /** parent's name, to disambiguate two "Sem título" in the list; empty when it lives at the root */
  under: string;
}

/** Errors of the parent_id PATCH mapped by code to their own copy (the rest becomes "failed"). */
type MoveErrorCode = "circular_move" | "invalid_parent" | "failed";

// --- folder glyph (1 stroke, inherits currentColor, same spirit as SourceIcon) ---

// SHARED mark: two heads, one stroke, inherits currentColor, same family as PageGlyph. Deliberately discreet
// (outline only, caption size): it is context information, not a badge. Appears on the row of a page that has
// invitees.
function PeopleGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M16 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20" />
      <circle cx="9" cy="7" r="3.2" />
      <path d="M22 20v-1.5a4 4 0 0 0-3-3.87" />
      <path d="M16.5 4.1a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

// --- breadcrumb (root = tab name; segments are user data, never t()) ---

function Crumbs({
  chain,
  onGo,
  leaf,
}: {
  chain: NotePage[];
  onGo: (folderId: string | null) => void;
  /**
   * Non-navigable last segment (e.g. the page open in the editor). With it, ALL folders of the chain become
   * buttons; without it, the last one is the "current".
   */
  leaf?: string;
}) {
  const { t } = useTranslation();
  return (
    <nav className="wr-crumbs" aria-label={t("writing.breadcrumb")}>
      <button type="button" className="wr-crumb" onClick={() => onGo(null)}>
        {t("writing.title")}
      </button>
      {chain.map((f, i) => {
        const current = leaf === undefined && i === chain.length - 1;
        const segTitle = f.title.trim() || t("writing.untitled");
        return (
          <span key={f.id} className="wr-crumb-seg">
            <span className="wr-crumb-sep" aria-hidden>
              /
            </span>
            {current ? (
              <span className="wr-crumb current" aria-current="location" title={segTitle}>
                {segTitle}
              </span>
            ) : (
              <button type="button" className="wr-crumb" onClick={() => onGo(f.id)} title={segTitle}>
                {segTitle}
              </button>
            )}
          </span>
        );
      })}
      {leaf !== undefined && (
        <span className="wr-crumb-seg">
          <span className="wr-crumb-sep" aria-hidden>
            /
          </span>
          <span className="wr-crumb current" aria-current="location" title={leaf}>
            {leaf}
          </span>
        </span>
      )}
    </nav>
  );
}

// --- "Move to…": a FIELD, not the whole tree inside a menu ---
//
// Before, ⋯ dumped the flattened tree with indentation, and it grew with the Notebook: it became a second column
// inside a tiny menu, with its own scrollbar. Worse: touching that bar closed the menu (ObjectMenu closes on any
// click outside the panel), so trying to scroll undid everything. Hierarchy does not fit in a popover.
//
// Now it does what Notion does: a field. Without typing anything, the root and the most recently edited pages show
// up, which is where the person moves to in almost every case. Typing filters by name. At most five rows: it never
// scrolls and never has a bar.
function MoveField({
  node,
  all,
  onPick,
}: {
  node: NotePage;
  all: NotePage[];
  onPick: (parentId: string | null) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const raiz = t("writing.title");

  const alvos = useMemo<MoveTarget[]>(() => {
    const here = node.parent_id ?? null;
    const termo = foldSimple(q.trim());
    const byId = new Map(all.map((p) => [p.id, p] as const));
    const out: MoveTarget[] = [];

    // the root heads the list (it is the most requested destination: "take this out of that")
    if (here !== null && (termo === "" || foldSimple(raiz).includes(termo))) {
      out.push({ id: null, label: raiz, under: "" });
    }

    const candidatas = all.filter((p) => {
      if (p.shared_root || p.shared_role === "member") return false; // another account's tree is not mine to touch
      if (p.id === node.id || p.id === here) return false; // itself, and where it already lives
      return !isSelfOrDescendant(all, node.id, p.id); // inside itself = cycle (the server would reject it)
    });

    const comNome = candidatas.map((p) => ({
      p,
      label: p.title.trim() || t("writing.untitled"),
    }));
    const filtradas = termo === "" ? comNome : comNome.filter((c) => foldSimple(c.label).includes(termo));

    // without a term: the most recently edited. With a term: those that START with it first.
    filtradas.sort((a, b) => {
      if (termo !== "") {
        const ca = Number(foldSimple(a.label).startsWith(termo));
        const cb = Number(foldSimple(b.label).startsWith(termo));
        if (ca !== cb) return cb - ca;
      }
      return b.p.updated_at.localeCompare(a.p.updated_at);
    });

    for (const c of filtradas) {
      if (out.length >= 5) break;
      const mae = c.p.parent_id ? byId.get(c.p.parent_id) : null;
      out.push({
        id: c.p.id,
        label: c.label,
        under: mae ? mae.title.trim() || t("writing.untitled") : "",
      });
    }
    return out;
  }, [all, node, q, raiz, t]);

  return (
    <div className="wr-move">
      <span className="eut-omenu-rowlabel">{t("writing.move")}</span>
      <input
        autoFocus
        type="text"
        className="wr-move-input"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("writing.moveWhere")}
        aria-label={t("writing.move")}
        // Enter picks the first of the list: whoever typed the name already knows where to drop it.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || alvos.length === 0) return;
          e.preventDefault();
          onPick(alvos[0]!.id);
        }}
      />
      {alvos.length === 0 ? (
        <p className="wr-move-none">{t("writing.moveNone")}</p>
      ) : (
        <div className="wr-move-list">
          {alvos.map((tg) => (
            <button
              key={tg.id ?? "root"}
              type="button"
              className="wr-move-opt"
              role="menuitem"
              onClick={() => onPick(tg.id)}
            >
              <span className="wr-move-opt-name">{tg.label}</span>
              {tg.under && <span className="wr-move-opt-under">{tg.under}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Content of a row's ⋯. It is its own component (not loose JSX) because "move" has state: the panel changes face
 * when you choose move. Since ObjectMenu only mounts the content with the panel OPEN, closing and reopening returns
 * to the two-row menu without clearing anything.
 */
function TreeRowMenu({
  node,
  all,
  allowMove,
  allowDelete,
  pinned,
  canMoveUp,
  canMoveDown,
  onTogglePin,
  onMoveUp,
  onMoveDown,
  onMove,
  onDelete,
}: {
  node: NotePage;
  all: NotePage[];
  /**
   * Moving restructures the tree: only the owner of the space does that (the worker answers 403 to invitees). In
   * another account's branch, the menu keeps only the trash.
   */
  allowMove: boolean;
  allowDelete: boolean;
  pinned: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onTogglePin: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMove: (parentId: string | null) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [movendo, setMovendo] = useState(false);
  const name = node.title.trim() || t("writing.untitled");
  const dentro = countInside(all, node.id);

  return (
    <ObjectMenu ariaLabel={`${t("writing.menu")} · ${name}`}>
      {(close) =>
        movendo ? (
          <MoveField
            node={node}
            all={all}
            onPick={(pid) => {
              onMove(pid);
              close();
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className="eut-omenu-item"
              role="menuitem"
              onClick={() => {
                onTogglePin();
                close();
              }}
            >
              {t(pinned ? "writing.unpin" : "writing.pin")}
            </button>
            {/* Dragging covers desktop; touch has no HTML5 drag, so this is the complete path and the only one
               that works by keyboard. */}
            {allowMove && (
              <>
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  disabled={!canMoveUp}
                  onClick={() => {
                    onMoveUp();
                    close();
                  }}
                >
                  {t("writing.moveUp")}
                </button>
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  disabled={!canMoveDown}
                  onClick={() => {
                    onMoveDown();
                    close();
                  }}
                >
                  {t("writing.moveDown")}
                </button>
                <button type="button" className="eut-omenu-item" role="menuitem" onClick={() => setMovendo(true)}>
                  {t("writing.move")}
                </button>
              </>
            )}
            {allowDelete && (
              <ConfirmDelete
                wrapClassName="eut-omenu-del"
                label={t("writing.delete")}
                triggerLabel={t("writing.delete")}
                question={dentro > 0 ? t("writing.confirmDeleteInside", { count: dentro }) : t("writing.confirmDelete")}
                confirmLabel={t("writing.delete")}
                onConfirm={onDelete}
              />
            )}
          </>
        )
      }
    </ObjectMenu>
  );
}

// --- editor of a page (reuses the note autosave) ---

function PageEditor({
  page,
  crumbs,
  insideCount,
  discardIfEmpty,
  onBack,
  backDest: backDestProp,
  narrow,
  navigationControl,
  onGo,
  onOpenPage,
  onCreatePage,
  pageTitles,
}: {
  page: NotePage;
  /** Pages where this one lives (root→parent), for the editor's breadcrumb. */
  crumbs: NotePage[];
  /** How many pages go along if this one is deleted (cascade): changes the trash question. */
  insideCount: number;
  /**
   * Can this page be DISCARDED on leaving, if it is still without title and body? Only the parent knows: it applies
   * exclusively to the page the APP seeded by itself in an empty Notebook.
   */
  discardIfEmpty: boolean;
  onBack: () => void;
  /** Name of the "←" destination when it is not the parent folder (on phones, returns to the tree). */
  backDest?: string;
  /** Phone: the action strip stays on one line; the full path appears right below. */
  narrow: boolean;
  navigationControl?: ReactNode;
  onGo: (folderId: string | null) => void;
  onOpenPage: (id: string) => void;
  onCreatePage: () => Promise<{ id: string }>;
  pageTitles: Record<string, string>;
}) {
  const { t } = useTranslation();
  const content = useNoteContentCheckpoint(page.id);
  const del = useDeleteNotePage();

  const [title, setTitle] = useState(page.title);
  const [body, setBody] = useState(page.body);
  const [saved, setSaved] = useState(true);
  // Honesty in the status: if the PATCH fails (e.g. body exceeded 100k → zod 400), say "not saved" instead of
  // leaving an eternal "saving…" that lies.
  const [saveError, setSaveError] = useState<"tooLong" | "failed" | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const isMember = page.shared_role === "member"; // page of a shared branch (I edit content, not structure)
  // ...but what I created inside the branch is my writing, and goes away by my hand (0042). With children inside,
  // no: DELETE cascades and what landed there may belong to the owner.
  const podeApagar = !isMember || (page.shared_mine === true && insideCount === 0);
  // Was it empty when OPENED? Together with `discardIfEmpty` (which only the parent can grant), this is what
  // authorizes discarding on leaving. A page that ALREADY had text never disappears for becoming empty.
  const openedEmpty = useRef(page.title.trim() === "" && page.body.trim() === "").current;
  const editSeq = useRef(0);
  const mounted = useRef(true);
  const latest = useRef({ title, body, discardIfEmpty, unsaved: false, pending: null as Promise<NotePage> | null });
  // Events update this ref before React renders. Cleanup/blur never read an older keystroke.
  latest.current.discardIfEmpty = discardIfEmpty;
  // HTTP may render before the encrypted local replica hydrates the same page.
  // Adopt its recovered content only before this editor has received any keystroke.
  useLayoutEffect(() => {
    if (editSeq.current !== 0) return;
    latest.current.title = page.title;
    latest.current.body = page.body;
    setTitle(page.title);
    setBody(page.body);
  }, [page.id, page.title, page.body]);
  // Until the first keystroke this editor adopts what another device saved; from then on it owns the text.
  const releasePull = useRef<null | (() => void)>(null);
  useEffect(
    () => () => {
      releasePull.current?.();
      releasePull.current = null;
    },
    [],
  );
  const schedule = (patch: { title?: string; body?: string }) => {
    releasePull.current ??= holdNotePull();
    const seq = ++editSeq.current;
    const snapshot = { title: patch.title ?? latest.current.title, body: patch.body ?? latest.current.body };
    Object.assign(latest.current, snapshot);
    latest.current.unsaved = true;
    setSaved(false);
    setSaveError(null);
    const pending = content.checkpoint(snapshot);
    latest.current.pending = pending;
    void pending.then(
      () => {
        if (seq === editSeq.current) latest.current.unsaved = false;
        if (!mounted.current || seq !== editSeq.current) return;
        setSaved(true);
        setSaveError(null);
      },
      () => {
        if (!mounted.current || seq !== editSeq.current) return;
        setSaveError(snapshot.body.length > NOTE_MAX ? "tooLong" : "failed");
      },
    );
  };
  const flush = () => content.flush();
  // On phones Android's back does the same as "←": saves and returns to the list. Without this the page does not
  // change the URL and back skipped the whole Notebook, going to the previous screen.
  const backRef = useRef(() => {});
  backRef.current = () => {
    flush();
    onBack();
  };
  useEffect(() => (narrow ? pushBackLayer(() => backRef.current()) : undefined), [narrow]);

  // A blank page OPENS READY TO WRITE: the cursor lands in the title by itself. Without this, clicking "+" gave an
  // open page and a cursor nowhere: the person had to aim at the title to start, in an app whose whole point is
  // removing steps between "I want to note it" and noting it. Only when the page is empty: on a page with text,
  // stealing focus would get in the way of someone who came just to read.
  const tituloRef = useRef<HTMLTextAreaElement>(null);
  const corpoRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (openedEmpty) tituloRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    const field = tituloRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [title]);

  // While this editor exists, the page tree does not revalidate on focus (see src/lib/writing.ts): a refetch in the
  // middle of autosave would put the old text back into the cache. The mount/unmount pair is symmetric, so
  // StrictMode in dev closes at zero.
  useEffect(() => {
    marcarEditorAberto(true);
    return () => marcarEditorAberto(false);
  }, []);

  // Reuse work already started by the input event. Async work begun at pagehide is
  // not a durability guarantee: only a completed local transaction is recoverable.
  useSaveOnExit(
    () => content.flush(),
    () => latest.current.unsaved,
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const l = latest.current;
      if (openedEmpty && l.discardIfEmpty && l.title.trim() === "" && l.body.trim() === "") {
        // Keep content/delete ordering for the exclusively seeded empty page.
        const discard = () => {
          if (content.isCurrent()) del.mutate(page.id);
        };
        if (l.pending) void l.pending.then(discard, discard);
        else discard();
      }
    };
  }, []);

  // "← <destination>" on back (Screen Rules §2): the parent folder by NAME (user data, never t()), or the Notebook
  // root when the page lives there. Matches the onBack target.
  const backFolder = crumbs.length > 0 ? crumbs[crumbs.length - 1] : null;
  const backDest = backDestProp ?? (backFolder ? backFolder.title.trim() || t("writing.untitled") : t("writing.title"));

  return (
    <div className="wr-editor">
      <div className="wr-editor-bar">
        {navigationControl}
        <button
          type="button"
          className="wr-back"
          onClick={() => {
            flush();
            onBack();
          }}
          title={backDest}
        >
          <span className="wr-back-arrow" aria-hidden>
            ←
          </span>
          <span className="wr-back-dest">{backDest}</span>
        </button>
        {/* On desktop the path shares the strip with the actions. On phones it goes right below to keep all
           parents clickable without squeezing status and menu on the same line. */}
        {!narrow && (
          <Crumbs
            chain={crumbs}
            onGo={(id) => {
              flush();
              onGo(id);
            }}
            leaf={title.trim() || t("writing.untitled")}
          />
        )}
        <span className={`wr-status${saveError ? " error" : ""}`} aria-live="polite">
          {saved
            ? t("writing.saved")
            : saveError
              ? t(saveError === "tooLong" ? "writing.tooLong" : "writing.notSaved")
              : t("writing.saving")}
        </span>
        <div className="wr-editor-actions">
          {/* The Edit/Done button DIED here. There is no read mode on a writing screen: in Word, Docs, Notion,
             Bear you never need to leave the text to see the text. It was the structural mistake behind the bold
             bug. Now the page is a single surface, and what remains in the bar are PAGE actions (share, delete). */}
          {/* Secondary page actions stay together in the same ⋯ used by other objects. On mobile this avoids the
             loose second row "Share / ×"; confirmation stays inline and a member of a shared branch never gets
             delete. */}
          <ObjectMenu ariaLabel={`${t("writing.options")} · ${title.trim() || t("writing.untitled")}`}>
            {(close) => (
              <>
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  onClick={() => {
                    setShareOpen((v) => !v);
                    close();
                  }}
                >
                  {t("share.share")}
                </button>
                {podeApagar && (
                  <ConfirmDelete
                    wrapClassName="eut-omenu-del"
                    label={t("writing.deletePage")}
                    triggerLabel={t("writing.deletePage")}
                    question={
                      insideCount > 0
                        ? t("writing.confirmDeleteInside", { count: insideCount })
                        : t("writing.confirmDelete")
                    }
                    confirmLabel={t("writing.delete")}
                    onConfirm={() => del.mutate(page.id, { onSuccess: onBack })}
                  />
                )}
              </>
            )}
          </ObjectMenu>
        </div>
      </div>
      {narrow && (
        <Crumbs
          chain={crumbs}
          onGo={(id) => {
            flush();
            onGo(id);
          }}
          leaf={title.trim() || t("writing.untitled")}
        />
      )}

      {shareOpen && (
        <NoteSharePanel
          node={page}
          onLeave={() => {
            setShareOpen(false);
            onBack();
          }}
        />
      )}

      <textarea
        ref={tituloRef}
        className="wr-title-input"
        value={title}
        rows={1}
        maxLength={TITLE_MAX}
        onChange={(e) => {
          const next = normalizeWritingTitle(e.target.value);
          setTitle(next);
          schedule({ title: next });
        }}
        onPaste={(e) => {
          const field = e.currentTarget;
          const next = insertWritingTitlePaste(
            field.value,
            field.selectionStart ?? field.value.length,
            field.selectionEnd ?? field.value.length,
            e.clipboardData.getData("text/plain") || e.clipboardData.getData("text"),
          );
          e.preventDefault();
          setTitle(next.value);
          schedule({ title: next.value });
          window.requestAnimationFrame(() => {
            field.focus();
            field.setSelectionRange(next.cursor, next.cursor);
          });
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          // Focus on the body also fires the title's blur, which is the single door for the flush. If the editor
          // has not yet exposed the node (mount window), it saves anyway.
          if (corpoRef.current) corpoRef.current.focus();
          else flush();
        }}
        onBlur={flush}
        aria-label={t("writing.titlePlaceholder")}
        placeholder={t("writing.titlePlaceholder")}
      />

      {/* ONE surface. Formatting happens in the text itself (Tiptap/ProseMirror), as in any decent editor: no
         asterisks on screen and no switching modes to see what was written. The body remains markdown:
         richtext.ts + tiptapBridge.ts translate at both ends, so encryption at rest, sharing and the index do
         not change. */}
      <Editor
        markdown={body}
        onChange={(md) => {
          setBody(md);
          schedule({ body: md });
        }}
        placeholder={t("writing.placeholder")}
        readOnly={false}
        ariaLabel={title.trim() || t("writing.untitled")}
        editorRef={corpoRef}
        onCreatePage={onCreatePage}
        onOpenPage={onOpenPage}
        pageTitles={pageTitles}
        onUploadImage={async (file) => {
          const upload = await prepareNoteImage(file);
          try {
            return await api.post<{ id: string }>(`/writing/${encodeURIComponent(page.id)}/images`, upload);
          } catch (error) {
            if (error instanceof ApiError && error.status === 413) throw new Error("quota_exceeded");
            throw error;
          }
        }}
      />
      {body.length >= NOTE_WARN && (
        <p className="wr-limit-warn" role="alert">
          {t("writing.nearLimit", { remaining: NOTE_MAX - body.length })}
        </p>
      )}
      {/* The counter only appears once there is text TO COUNT. It used to be lit from the first word ("6 palavras
         · 29 de 100000 caracteres"), and a three-line note does not need statistics underneath: it becomes a
         scoreboard in an app that has none. The ceiling is only stated when it is close enough to matter. */}
      {countWords(body) >= 120 && (
        <div className="wr-count" data-warn={body.length >= NOTE_WARN ? "1" : "0"} aria-live="polite">
          {t("writing.wordCount", { count: countWords(body) })}
          {body.length >= NOTE_WARN * 0.6 && <> · {t("writing.charCount", { n: body.length, max: NOTE_MAX })}</>}
        </div>
      )}
    </div>
  );
}

// --- node row (folder or page) with ⋯ menu on the object itself (always visible) ---

// --- fixed tree: the column that never leaves the screen ---
//
// The Notebook was STACK navigation: each folder replaced the whole screen, so going from a page in "Casa" to
// another in "Leituras" cost up, up, down, down. The side column that existed showed only the SIBLINGS of the open
// page: halfway there. Now the whole hierarchy is visible all the time and any node is one click from any other.
//
// The data model always supported this: `note_pages` has been self-referential since 0004 (parent_id + kind +
// position). The screen was what did not keep up.

// --- where the Notebook opens ---
//
// Resume the LAST open page. It used to be a white panel waiting for a click: the person arrived at the Notebook
// and there was nothing, not even what they were writing ten minutes earlier. No good reference does that: Notion
// has "Open on start: last visited page" as default and Apple Notes reopens the last edited note. The alternative
// out there is a welcome screen with buttons (Notion's "Get started with: Ask AI, Database, Form, Templates"), a
// feature showcase, the opposite of what this app is.
//
// Stored per account in localStorage (same `eut:<key>:<account>` convention as the Tasks filter). If the stored
// page is gone, it falls back to the most recently edited one; if the Notebook is empty, the seeder opens a blank
// one.
const ULTIMA_KEY = "eut:writing_last_page";

function lerUltimaPagina(userId: string): string | null {
  try {
    return localStorage.getItem(`${ULTIMA_KEY}:${userId}`);
  } catch {
    return null;
  } // private mode
}
function guardarUltimaPagina(userId: string, id: string): void {
  try {
    localStorage.setItem(`${ULTIMA_KEY}:${userId}`, id);
  } catch {
    /* private mode: just does not resume */
  }
}

/** The page the app itself created in an empty Notebook. Kept on the device: closing or reloading the tab skips the
 *  discard on leaving, and the next visit still has to know that this empty page is not the person's. */
const SEEDED_KEY = "eut:writing_seeded_page";
function readSeededPage(userId: string | null): string | null {
  try {
    return userId ? localStorage.getItem(`${SEEDED_KEY}:${userId}`) : null;
  } catch {
    return null;
  }
}
function keepSeededPage(userId: string | null, id: string): void {
  try {
    if (userId) localStorage.setItem(`${SEEDED_KEY}:${userId}`, id);
  } catch {
    /* private mode: the discard works until the tab closes */
  }
}

/**
 * Direct children of a node, in the order the server sent. Another account's branch stays out: it lives in the
 * "Compartilhado comigo" section and is not a child of anything of mine.
 */
function childrenOf(all: NotePage[], parentId: string | null): NotePage[] {
  return directWritingChildren(all, parentId);
}

/**
 * Direct children, in persisted order. The function is shared by the tree and the index inside the page so the two
 * surfaces never disagree about the hierarchy.
 */
export function directWritingChildren<T extends Pick<NotePage, "parent_id" | "position" | "shared_root">>(
  all: T[],
  parentId: string | null,
): T[] {
  return all
    .filter((p) => (p.parent_id ?? null) === parentId && !p.shared_root)
    .slice()
    .sort((a, b) => a.position - b.position);
}

/**
 * Swaps a page's place among siblings. Distinct positions require only two PATCHes; legacy data with repeated
 * positions is normalized once to recover an unambiguous order.
 */
export function writingPositionUpdates<T extends Pick<NotePage, "id" | "position">>(
  siblings: T[],
  id: string,
  direction: -1 | 1,
): Array<{ id: string; position: number }> {
  const ordered = siblings
    .map((page, index) => ({ page, index }))
    .sort((a, b) => a.page.position - b.page.position || a.index - b.index)
    .map(({ page }) => page);
  const from = ordered.findIndex((page) => page.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= ordered.length) return [];
  const target = ordered[to]!;
  const current = ordered[from]!;
  if (current.position !== target.position) {
    return [
      { id: current.id, position: target.position },
      { id: target.id, position: current.position },
    ];
  }
  [ordered[from], ordered[to]] = [ordered[to]!, ordered[from]!];
  return ordered.flatMap((page, position) => (page.position === position ? [] : [{ id: page.id, position }]));
}

export type WritingDropPlacement = "before" | "inside" | "after";

/** Computes the persisted order of a drag. Row edges reorder; the center nests. */
export function writingDropUpdates<T extends Pick<NotePage, "id" | "parent_id" | "position" | "shared_root">>(
  all: T[],
  draggedId: string,
  targetId: string,
  placement: WritingDropPlacement,
): Array<{ id: string; parent_id?: string | null; position: number }> {
  const dragged = all.find((page) => page.id === draggedId);
  const target = all.find((page) => page.id === targetId);
  if (!dragged || !target || dragged.id === target.id) return [];

  if (placement === "inside") {
    if ((dragged.parent_id ?? null) === target.id) return [];
    const position = directWritingChildren(all, target.id).reduce((max, page) => Math.max(max, page.position), -1) + 1;
    return [{ id: dragged.id, parent_id: target.id, position }];
  }

  const parentId = target.parent_id ?? null;
  const siblings = directWritingChildren(all, parentId).filter((page) => page.id !== dragged.id);
  const targetIndex = siblings.findIndex((page) => page.id === target.id);
  if (targetIndex < 0) return [];
  const insertion = targetIndex + (placement === "after" ? 1 : 0);
  siblings.splice(insertion, 0, dragged);

  return siblings.flatMap((page, position) => {
    const movedParent = page.id === dragged.id && (dragged.parent_id ?? null) !== parentId;
    if (!movedParent && page.position === position) return [];
    return [{ id: page.id, ...(movedParent ? { parent_id: parentId } : {}), position }];
  });
}

/**
 * How many pages go ALONG if this node is deleted (DELETE cascades the whole subtree). The trash question needs
 * this number: "Delete this page?" on a page with ten inside would be a lie, and the only one who loses the text is
 * the person.
 */
function countInside(all: NotePage[], id: string): number {
  return childrenOf(all, id).reduce((n, kid) => n + 1 + countInside(all, kid.id), 0);
}

/**
 * Is `nodeId` in the subtree of `rootId` (or is it it)? Blocks dragging: a page cannot go into itself or into its
 * own child. The server would refuse with `circular_move`; here it does not even let you drop.
 */
function isSelfOrDescendant(all: NotePage[], rootId: string, nodeId: string): boolean {
  if (rootId === nodeId) return true;
  const stack = [rootId];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const p of all) {
      if ((p.parent_id ?? null) !== id) continue;
      if (p.id === nodeId) return true;
      stack.push(p.id); // every page can have children: descending only into folders let the cycle through
    }
  }
  return false;
}

interface TreeDrag {
  /** Node being dragged, or null. A member of a shared branch does not drag (the worker refuses). */
  dragId: string | null;
  /** Target under the cursor: `undefined` = none, `null` = the Notebook root. */
  dropId: string | null | undefined;
  placement: WritingDropPlacement;
  canDrop: (targetId: string | null, placement?: WritingDropPlacement) => boolean;
  onStart: (id: string) => void;
  onOver: (targetId: string | null, placement?: WritingDropPlacement) => void;
  onLeave: () => void;
  onDrop: (targetId: string | null, placement?: WritingDropPlacement) => void;
  onEnd: () => void;
}

function InlinePageCreate({
  title,
  pending,
  failed,
  onTitle,
  onCreate,
  onCancel,
  folder = false,
}: {
  folder?: boolean;
  title: string;
  pending: boolean;
  failed: boolean;
  onTitle: (title: string) => void;
  onCreate: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onCreate();
  };
  return (
    <form className="wr-tree-create" onSubmit={submit}>
      <input
        autoFocus
        value={title}
        maxLength={TITLE_MAX}
        placeholder={t(folder ? "writing.folderNamePlaceholder" : "writing.titlePlaceholder")}
        aria-label={t(folder ? "writing.folderNamePlaceholder" : "writing.titlePlaceholder")}
        onChange={(event) => onTitle(normalizeWritingTitle(event.target.value))}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="wr-tree-create-actions">
        <button type="submit" disabled={pending || !title.trim()}>
          {t(folder ? "writing.createFolder" : "writing.createPage")}
        </button>
        <button type="button" disabled={pending} onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
      {failed && <p role="alert">{t("writing.createFailed")}</p>}
    </form>
  );
}

function TreeBranch({
  all,
  parentId,
  roots,
  depth,
  expanded,
  onToggle,
  selectedId,
  onOpenPage,
  onAddInside,
  renderCreate,
  renderMenu,
  drag,
  linkedAreaOf,
}: {
  all: NotePage[];
  parentId: string | null;
  /**
   * Replaces `childrenOf(parentId)` at the FIRST level. Used by the "Compartilhado comigo" section: another
   * account's branch roots are not children of anything of mine, but from there down the tree is the same, with
   * caret, "+" and visible children. Before they were flat buttons and what existed INSIDE the shared branch did
   * not appear in the column.
   */
  roots?: NotePage[];
  depth: number;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  selectedId: string | null;
  onOpenPage: (id: string) => void;
  /** Creates a page INSIDE this one. This is what replaced "+ folder". */
  onAddInside: (parentId: string) => void;
  renderCreate: (parentId: string) => ReactNode;
  /** Row ⋯ menu (move/delete). Lives here because the tree became the only navigation. */
  renderMenu: (node: NotePage) => ReactNode;
  drag: TreeDrag;
  linkedAreaOf: (node: NotePage) => { name: string; color: string } | null;
}) {
  const { t } = useTranslation();
  const nodes = roots ?? childrenOf(all, parentId);
  if (nodes.length === 0) return null;

  return (
    <ul className="wr-tree-list" role="group">
      {nodes.map((node) => {
        const kids = childrenOf(all, node.id).length > 0;
        const folder = node.kind === "folder";
        const open = expanded.has(node.id);
        const current = selectedId === node.id;
        const dropping = drag.dropId === node.id && drag.canDrop(node.id, drag.placement);
        const area = linkedAreaOf(node);
        const name = node.title.trim() || t("writing.untitled");

        return (
          <li key={node.id} className="wr-tree-item">
            <div
              className={`wr-tree-row${drag.dragId === node.id ? " dragging" : ""}${dropping ? ` dropping drop-${drag.placement}` : ""}`}
              style={{ "--depth": depth } as CSSProperties}
              // Dropping works on ANY row: every page accepts a page inside (the same thing the row's "+" does).
              // Accepting only on folders left half the tree inert.
              onDragOver={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = (e.clientY - rect.top) / Math.max(rect.height, 1);
                const placement: WritingDropPlacement = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "inside";
                if (!drag.canDrop(node.id, placement)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                drag.onOver(node.id, placement);
              }}
              onDragLeave={drag.onLeave}
              onDrop={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = (e.clientY - rect.top) / Math.max(rect.height, 1);
                const placement: WritingDropPlacement = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "inside";
                if (!drag.canDrop(node.id, placement)) return;
                e.preventDefault();
                drag.onDrop(node.id, placement);
              }}
            >
              {kids || folder ? (
                <button
                  type="button"
                  className="wr-tree-caret"
                  aria-expanded={open}
                  aria-label={`${t("writing.togglePages")} · ${name}`}
                  onClick={() => onToggle(node.id)}
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="m3.5 1.5 3.5 3.5-3.5 3.5" />
                  </svg>
                </button>
              ) : (
                <span className="wr-tree-caret-gap" aria-hidden />
              )}
              <button
                type="button"
                className="wr-tree-name"
                aria-current={current ? "page" : undefined}
                aria-expanded={folder ? open : undefined}
                title={name}
                draggable={drag.dragId === null || drag.dragId === node.id}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  // Firefox only starts the drag if there is data in dataTransfer.
                  e.dataTransfer.setData("text/plain", node.id);
                  drag.onStart(node.id);
                }}
                onDragEnd={drag.onEnd}
                // A folder is a container: tapping opens and closes it. A page opens the text.
                onClick={() => (folder ? onToggle(node.id) : onOpenPage(node.id))}
              >
                <span className="wr-tree-icon">{folder ? <FolderGlyph /> : <PageGlyph />}</span>
                <span className="wr-tree-label">{name}</span>
                {/* A page of MINE that has invitees. Without this mark, what I share gets mixed in the middle of
                   the tree with no sign, and there was nowhere in the app that answered "what here is ours?". It
                   stays on the row, not in a separate section (Notion's way), because moving the page to another
                   section would be a LIE: deleting cascades through the real tree, and it still lives inside its
                   parent. */}
                {node.shared_role === "owner" && (
                  <span className="wr-tree-shared-mark" title={t("share.sharedMark")}>
                    <span className="eut-sr-only">{t("share.sharedMark")}</span>
                    <PeopleGlyph />
                  </span>
                )}
                {area && <span className="wr-tree-area" style={{ background: area.color }} aria-hidden />}
              </button>
              {/* Create INSIDE this page. Replaces the old "+ folder": there are no more folders, there is a page
                 with pages inside, and this "+" is what brings the hierarchy to life. Always visible (never
                 hover-only: touch has no hover). */}
              <button
                type="button"
                className="wr-tree-add"
                aria-label={`${t("writing.newInside")} · ${name}`}
                onClick={() => onAddInside(node.id)}
              >
                <span aria-hidden>+</span>
              </button>
              {renderMenu(node)}
            </div>
            <div className="wr-tree-create-slot" style={{ "--depth": depth + 1 } as CSSProperties}>
              {renderCreate(node.id)}
            </div>
            {/* Without "no page inside": the caret only exists on those that HAVE children, so there is no more
               way to open an empty branch and stare at the hole. */}
            {folder && open && !kids && (
              <p className="wr-tree-empty-folder" style={{ "--depth": depth + 1 } as CSSProperties}>
                {t("writing.folderEmpty")}
              </p>
            )}
            {kids && open && (
              <TreeBranch
                all={all}
                parentId={node.id}
                depth={depth + 1}
                expanded={expanded}
                onToggle={onToggle}
                selectedId={selectedId}
                onOpenPage={onOpenPage}
                onAddInside={onAddInside}
                renderCreate={renderCreate}
                renderMenu={renderMenu}
                drag={drag}
                linkedAreaOf={linkedAreaOf}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

// --- fixed tree

// --- page ---

export function WritingPage() {
  const firstAction = useFirstAction();
  const { t } = useTranslation();
  const pagesQuery = useNotePages();
  const categoriesQuery = useCategories();
  const { data: me } = useAuth();
  const meId = me?.id ?? null; // the "where I stopped" memory is per account (the machine may be shared)
  const create = useCreateNotePage();
  const update = useUpdateNotePage();
  const del = useDeleteNotePage();
  const pins = useWritingPins();
  const { runtime: writingRuntime, state: writingConnection } = useWritingConnection();

  // N17: the Area page opens the linked folder via /writing?folder=<id>: we read the raw search (the route does not
  // validate a schema) and seed the initial folderId ONCE; navigating inside the Notebook stays free afterwards.
  const search = useSearch({ strict: false }) as { folder?: string; page?: string };
  const [folderId, setFolderId] = useState<string | null>(() =>
    typeof search.folder === "string" ? search.folder : null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    typeof search.page === "string" ? search.page : null,
  );
  const [query, setQuery] = useState("");
  // Only changes navigation: the editor stays mounted with the same checkpoint and selection.
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  /**
   * Folders open in the tree. Starts with the `?folder=` chain already open (otherwise the person arrives from the
   * Area and the tree does not show where they are).
   */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /**
   * On phones the Notebook is a STACK of two screens: the tree OR the open page, never both. It used to be a drawer
   * behind a ☰, and that produced two defects at once: with no page open the panel was BLANK with a lone ☰, and
   * with a page open the top stacked ☰ + "← Caderno" + path on two lines + "saved" + ⋯ in 390px. Notion, Bear and
   * Apple Notes use a stack on phones for the same reason: the tree is the screen, not a menu hidden behind a
   * gesture. The media query decides the COMPONENT (only one of the two reaches the DOM), not the style: see
   * useMediaQuery.
   */
  const narrow = useMediaQuery("(max-width: 61.99rem)");
  useEffect(
    () =>
      subscribeWritingHome(() => {
        if (narrow) setSelectedId(null);
      }),
    [narrow],
  );
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null | undefined>(undefined);
  const [dropPlacement, setDropPlacement] = useState<WritingDropPlacement>("inside");
  /**
   * Final order already drawn while the position PATCHes finish. Without this, each intermediate response made the
   * whole list move one row at a time.
   */
  const [orderPreview, setOrderPreview] = useState<Map<string, { parent_id: string | null; position: number }> | null>(
    null,
  );
  const treeScrollRef = useRef<HTMLDivElement>(null);
  const treeScrollTop = useRef(0);
  /** Failure of the last "move" (drag or ⋯ menu): disappears on the next move. */
  const [moveError, setMoveError] = useState<MoveErrorCode | null>(null);
  const [createParentId, setCreateParentId] = useState<string | null | undefined>(undefined);
  const [createKind, setCreateKind] = useState<"page" | "folder">("page");
  const [createTitle, setCreateTitle] = useState("");
  const [createFailed, setCreateFailed] = useState(false);

  const persistedPages = pagesQuery.data ?? [];
  const all = orderPreview
    ? persistedPages.map((page) => {
        const preview = orderPreview.get(page.id);
        return preview ? { ...page, ...preview } : page;
      })
    : persistedPages;
  const byId = new Map(all.map((p) => [p.id, p] as const));
  const pinnedPages = [...pins.pinnedIds].flatMap((id) => {
    const page = byId.get(id);
    return page ? [page] : [];
  });
  // N17: resolves a folder's link (category_id) to the corresponding Area (color + name). Only makes sense on MY
  // folders: another account's branch arrives without category_id (the worker hides it).
  const catById = new Map((categoriesQuery.data ?? []).map((c) => [c.id, c] as const));
  const linkedAreaOf = (node: NotePage): { name: string; color: string } | null => {
    const catId = (node as NotePage & { category_id?: string | null }).category_id;
    if (!catId) return null;
    const cat = catById.get(catId);
    return cat ? { name: cat.name, color: cat.color ?? "var(--accent)" } : null;
  };
  // branches another account shared with me (the root of each) → "Compartilhado comigo" section at the root
  const sharedRoots = all.filter((p) => p.shared_root);

  // the current folder may have been deleted (another tab/session) → falls back to the root without breaking
  const currentFolder = folderId ? (byId.get(folderId) ?? null) : null;
  const hereId = currentFolder ? currentFolder.id : null;

  // The root of a shared branch carries the parent_id it had in the OWNER's account (often null) → without
  // excluding it, it would also appear at MY root. It lives only in "Compartilhado comigo" (shared_root); the
  // branch's descendants stay normal inside it (they are not roots).

  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;

  // These must come BEFORE the early return (opening a page, below): hooks cannot sit behind a conditional return
  // (React #300: "rendered fewer hooks than expected"). The index is expensive (folds accents of all bodies) and
  // only changes when the server responds, never on every keystroke. useDeferredValue lets the field respond
  // immediately and the list catch up a frame later.
  const index = useMemo(() => buildIndex(all), [all]);
  const deferredQuery = useDeferredValue(query);
  const searching = deferredQuery.trim().length > 0;
  const hits = useMemo(() => (searching ? searchPages(index, deferredQuery) : []), [searching, index, deferredQuery]);

  // The tree is only useful if it shows WHERE YOU ARE: whenever the current folder or the open page changes, the
  // chain of folders down to it opens by itself. It only OPENS: it never closes what the person opened by hand,
  // otherwise navigating would undo what they arranged.
  const anchorId = selected ? (selected.parent_id ?? null) : hereId;
  const anchorChainKey = chainOf(byId, anchorId ? (byId.get(anchorId) ?? null) : null)
    .map((f) => f.id)
    .join("/");
  useEffect(() => {
    if (!anchorChainKey) return;
    const ids = anchorChainKey.split("/");
    setExpanded((prev) => {
      if (ids.every((id) => prev.has(id))) return prev; // nothing to open: does not re-render
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }, [anchorChainKey]);

  // AN EMPTY NOTEBOOK OPENS READY TO WRITE. Before, there was a poster with title, text and button, and the person
  // had to click before being able to write: three steps between "I want to note it" and noting it. Now the first
  // page is created by itself and the cursor is already in it. This leaves no junk: THIS page (and only it) is
  // discarded on leaving if it stays without title and body: the app created it without being asked, so the app
  // cleans it up.
  //
  // The id is kept because the discard must NOT apply to anyone else. While the rule was "any page that was empty
  // when opened", the Notebook ate data by itself: creating a child inside a still untitled page unmounted the
  // parent's editor, the parent deleted itself, and DELETE cascades: the freshly created child went along (7 pages
  // became 5 in one click). And an empty page kept on purpose (a place to fill later) evaporated just by being
  // opened and closed. A page the PERSON asked for stays, even empty, as in Notion.
  const semeouPrimeira = useRef(false);
  const semeadaId = useRef<string | null>(readSeededPage(meId));
  useEffect(() => {
    if (semeouPrimeira.current || create.isError) return;
    if (
      !shouldSeedWritingPage({
        narrow: narrow && !(firstAction?.kind === "note" && !firstAction.createdOn),
        loading: pagesQuery.isLoading,
        pageCount: all.length,
        selectedId,
        folder: typeof search.folder === "string" ? search.folder : null,
        pending: create.isPending,
      })
    )
      return;
    semeouPrimeira.current = true;
    create.mutate(
      { kind: "page", parent_id: null, title: "" },
      {
        onSuccess: (res) => {
          semeadaId.current = res.page.id;
          keepSeededPage(meId, res.page.id);
          setSelectedId(res.page.id);
        },
        onError: () => {
          semeouPrimeira.current = false;
        },
      },
    );
  }, [narrow, pagesQuery.isLoading, all.length, selectedId, create, search.folder, meId]);

  // A NOTEBOOK WITH PAGES OPENS WHERE YOU STOPPED (see ULTIMA_KEY, at the top of the file). Runs once, when the
  // tree arrives. If a `?folder=` came in the URL (the door the Area uses), it wins.
  const retomou = useRef(false);
  useEffect(() => {
    if (retomou.current || pagesQuery.isLoading || selectedId) return;
    if (all.length === 0) return; // on desktop the seeder handles it; on phones the empty selection stays visible
    if (
      !shouldResumeWritingPage({
        narrow: narrow && !(firstAction?.kind === "note" && !firstAction.createdOn),
        folder: typeof search.folder === "string" ? search.folder : null,
        page: typeof search.page === "string" ? search.page : null,
      })
    ) {
      retomou.current = true;
      return;
    }
    retomou.current = true;
    const meus = all.filter((p) => !p.shared_root);
    const guardada = meId ? lerUltimaPagina(meId) : null;
    const alvo =
      (guardada ? meus.find((p) => p.id === guardada) : null) ??
      // stored one deleted (or first visit): the most recently edited is the most honest bet
      [...meus].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    if (alvo) setSelectedId(alvo.id);
  }, [narrow, pagesQuery.isLoading, all, selectedId, meId, search.folder, search.page]);

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const goTo = (id: string | null) => {
    setFolderId(id);
    setSelectedId(null);
  };

  /**
   * Opening a page from the tree is NOT navigating: the column never leaves the screen, and the context follows the
   * open page so the editor's "←" returns to the right place.
   */
  const openPage = (id: string) => {
    const node = byId.get(id);
    setFolderId(node ? (node.parent_id ?? null) : null);
    setSelectedId(id);
    if (meId) guardarUltimaPagina(meId, id); // this is where the next visit resumes from
  };

  /**
   * Every creation is a PAGE. There are no more folders: a page with pages inside does the same job, and the
   * duality only confused: the different icon said nothing useful.
   */
  const createPage = async (parentId: string | null = hereId, open = true, title = "") => {
    if (parentId) setExpanded((prev) => new Set(prev).add(parentId)); // the new page has to appear
    const res = await create.mutateAsync({ kind: "page", parent_id: parentId, title });
    if (open) openPage(res.page.id);
    return res.page;
  };
  const startPage = (parentId: string | null = hereId) => {
    if (create.isPending) return;
    void createPage(parentId, true, "");
  };
  /** A folder is born with a name (the inline field) and stays open, ready to receive pages. */
  const startFolder = (parentId: string | null = null) => {
    if (create.isPending) return;
    setCreateKind("folder");
    setCreateParentId(parentId);
    setCreateTitle("");
    setCreateFailed(false);
  };
  const cancelPage = () => {
    if (create.isPending) return;
    setCreateParentId(undefined);
    setCreateTitle("");
    setCreateFailed(false);
    setCreateKind("page");
  };
  const submitPage = async () => {
    if (createParentId === undefined || !createTitle.trim() || create.isPending) return;
    setCreateFailed(false);
    try {
      if (createKind === "folder") {
        if (createParentId) setExpanded((prev) => new Set(prev).add(createParentId));
        const res = await create.mutateAsync({ kind: "folder", parent_id: createParentId, title: createTitle.trim() });
        setExpanded((prev) => new Set(prev).add(res.page.id));
      } else {
        await createPage(createParentId, true, createTitle.trim());
      }
      setCreateParentId(undefined);
      setCreateTitle("");
      setCreateKind("page");
    } catch {
      setCreateFailed(true);
    }
  };
  const renderCreate = (parentId: string | null) =>
    createParentId === parentId ? (
      <InlinePageCreate
        folder={createKind === "folder"}
        title={createTitle}
        pending={create.isPending}
        failed={createFailed}
        onTitle={setCreateTitle}
        onCreate={() => {
          void submitPage();
        }}
        onCancel={cancelPage}
      />
    ) : null;

  const pageTitles = useMemo(() => Object.fromEntries(all.map((node) => [node.id, node.title])), [all]);

  /**
   * Move a node. The error APPEARS (a line at the top of the column): before, both callers passed `onError: () =>
   * {}` and a failed move was silent: the page went back by itself to where it came from on the next refetch and
   * nobody knew why.
   */
  const moveNode = (node: NotePage, parentId: string | null) => {
    setMoveError(null);
    // The destination page opens by itself: moving something into it and not seeing where it landed is losing the
    // item. Applies to both paths (dragging and the ⋯ field), which is why it lives here, not in the caller.
    if (parentId) setExpanded((prev) => new Set(prev).add(parentId));
    update.mutate(
      { id: node.id, parent_id: parentId },
      {
        onError: (e) =>
          setMoveError(
            e instanceof ApiError && (e.message === "circular_move" || e.message === "invalid_parent")
              ? e.message
              : "failed",
          ),
      },
    );
  };

  const reorderNode = async (node: NotePage, direction: -1 | 1) => {
    setMoveError(null);
    const updates = writingPositionUpdates(childrenOf(all, node.parent_id ?? null), node.id, direction);
    if (updates.length === 0) return;
    setOrderPreview(
      new Map(
        updates.flatMap((change) => {
          const page = byId.get(change.id);
          return page ? [[change.id, { parent_id: page.parent_id ?? null, position: change.position }] as const] : [];
        }),
      ),
    );
    try {
      for (const change of updates) await update.mutateAsync(change);
    } catch {
      setMoveError("failed");
    } finally {
      setOrderPreview(null);
    }
  };

  // Dragging by the row is the direct path: top/bottom edges reorder, center nests. The ⋯ menu remains as the
  // keyboard and touch alternative, where HTML5 drag does not exist. The dragged node lives in a REF, not just in
  // state. `dragover` is cancelable and needs to decide right away whether to accept the target; reading state, the
  // first event runs with the closure from before the re-render and refuses a valid destination. State mirrors the
  // ref only for visuals (opacity/highlight).
  const draggedRef = useRef<string | null>(null);
  const canDrop = (targetId: string | null, placement: WritingDropPlacement = "inside"): boolean => {
    const node = draggedRef.current ? (byId.get(draggedRef.current) ?? null) : null;
    if (!node) return false;
    if (targetId === null) return (node.parent_id ?? null) !== null;
    if (node.id === targetId) return false;
    if (placement === "inside" && (node.parent_id ?? null) === targetId) return false;
    if (targetId !== null && isSelfOrDescendant(all, node.id, targetId)) return false;
    return true;
  };
  const treeDrag: TreeDrag = {
    dragId,
    dropId,
    placement: dropPlacement,
    canDrop,
    onStart: (id) => {
      draggedRef.current = id;
      setDragId(id);
    },
    onOver: (id, placement = "inside") => {
      setDropId(id);
      setDropPlacement(placement);
    },
    onLeave: () => setDropId(undefined),
    onEnd: () => {
      draggedRef.current = null;
      setDragId(null);
      setDropId(undefined);
    },
    onDrop: (targetId, placement = "inside") => {
      const node = draggedRef.current ? (byId.get(draggedRef.current) ?? null) : null;
      const ok = canDrop(targetId, placement);
      draggedRef.current = null;
      setDragId(null);
      setDropId(undefined);
      if (!node || !ok) return;
      if (targetId === null) {
        moveNode(node, null);
        return;
      }
      const updates = writingDropUpdates(all, node.id, targetId, placement);
      if (updates.length === 0) return;
      if (placement === "inside") setExpanded((prev) => new Set(prev).add(targetId));
      setMoveError(null);
      setOrderPreview(
        new Map(
          updates.flatMap((change) => {
            const page = byId.get(change.id);
            if (!page) return [];
            return [
              [
                change.id,
                {
                  parent_id: change.parent_id === undefined ? (page.parent_id ?? null) : change.parent_id,
                  position: change.position,
                },
              ] as const,
            ];
          }),
        ),
      );
      void (async () => {
        try {
          for (const change of updates) await update.mutateAsync(change);
        } catch {
          setMoveError("failed");
        } finally {
          setOrderPreview(null);
        }
      })();
    },
  };

  /**
   * Dragging DISABLED. The "Compartilhado comigo" section reuses the same tree, but the structure there belongs to
   * the origin account: the worker answers 403 to an invitee moving/reordering, so it does not even start.
   */
  const semDrag: TreeDrag = {
    dragId: null,
    dropId: undefined,
    placement: "inside",
    canDrop: () => false,
    onStart: () => {},
    onOver: () => {},
    onLeave: () => {},
    onDrop: () => {},
    onEnd: () => {},
  };

  /**
   * The ⋯ of a tree row: the same in both sections.
   *
   * In ANOTHER account's branch I neither move nor delete what belongs to the owner (silent 403). But the page I
   * created there (shared_mine, migrations/0042) is my writing: without the trash, creating by mistake in the
   * shared notebook would become an item only the other person could remove. While it has children, the trash
   * disappears: DELETE cascades, and what landed inside may belong to the owner.
   */
  const renderRowMenu = (node: NotePage): ReactNode => {
    const alheio = node.shared_role === "member";
    const podeApagar = !alheio || (node.shared_mine === true && countInside(all, node.id) === 0);
    const siblings = childrenOf(all, node.parent_id ?? null);
    const siblingIndex = siblings.findIndex((page) => page.id === node.id);
    return (
      <TreeRowMenu
        node={node}
        all={all}
        allowMove={!alheio}
        allowDelete={podeApagar}
        pinned={pins.isPinned(node.id)}
        canMoveUp={!alheio && siblingIndex > 0}
        canMoveDown={!alheio && siblingIndex >= 0 && siblingIndex < siblings.length - 1}
        onTogglePin={() => pins.toggle(node.id)}
        onMoveUp={() => {
          void reorderNode(node, -1);
        }}
        onMoveDown={() => {
          void reorderNode(node, 1);
        }}
        onMove={(parentId) => moveNode(node, parentId)}
        onDelete={() => {
          if (selectedId === node.id) setSelectedId(null);
          del.mutate(node.id);
        }}
      />
    );
  };

  // Size of the whole notebook: this number decides whether the column search appears. Another account's branch
  // does not count: it lives in its own shared section.
  const pageCount = all.filter((p) => !p.shared_root).length;

  // "+ page" ALWAYS visible (CRITERIOS §2.5, LOCKED): creating never lives behind management; move/delete live in
  // each row's ⋯ menu. Screen Rules §3: creation is a full-width DASHED ghost button (never bare "+ text").

  // Every tree row opens in the editor, including old rows born as `folder`. While this required kind === "page",
  // clicking an old folder selected the row and left the right panel EMPTY: a click that did nothing.
  const openPageNode = selected;
  const editorHome = openPageNode?.parent_id ? (byId.get(openPageNode.parent_id) ?? null) : null;

  // Phone: one screen at a time. With no open page the TREE is the screen (it used to be a blank with ☰); with an
  // open page the editor takes the whole screen and "←" returns to the tree.
  const mostraArvore = !narrow || !openPageNode;
  const mostraPainel = !narrow || !!openPageNode;
  const treeHidden = !narrow && !!openPageNode && treeCollapsed;
  useLayoutEffect(() => {
    if (mostraArvore && treeScrollRef.current) treeScrollRef.current.scrollTop = treeScrollTop.current;
  }, [mostraArvore]);

  return (
    // The tree can be collapsed without unmounting the editor or losing its selection. On phones, tree and editor
    // remain successive screens.
    <div
      className={`eut-writing wr-shell ${styles.page}`}
      data-narrow={narrow ? "sim" : "nao"}
      data-tree-hidden={treeHidden}
    >
      <WritingSyncStatus runtime={writingRuntime} state={writingConnection} />
      {mostraArvore && (
        <aside id="writing-navigation" className="wr-tree-col" aria-label={t("writing.tree")} hidden={treeHidden}>
          {/* The column's shell draws the vertical rule and runs from top to bottom of the content; this core is
             what STICKS on scroll (sticky) and scrolls inside. They were the same div, so the rule ended with
             the last tree row: a short stroke in the middle of nowhere. */}
          <div className="wr-tree-inner">
            {/* Search of the WHOLE notebook. Lives in the column because it is navigation: find and open, without
               leaving what is open on the right. Only appears when there is enough notebook to search. */}
            {!pagesQuery.isLoading && pageCount >= 6 && (
              <div className="wr-tree-search">
                <input
                  type="search"
                  className="wr-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("writing.searchPlaceholder")}
                  aria-label={t("writing.search")}
                />
              </div>
            )}

            {/* A failed move cannot be silent: the node stays where it was and the line says why. */}
            {moveError && (
              <p className="wr-move-error" role="alert">
                {t(`writing.moveError.${moveError}`)}
              </p>
            )}

            <div
              className="wr-tree-scroll"
              ref={treeScrollRef}
              onScroll={(event) => {
                treeScrollTop.current = event.currentTarget.scrollTop;
              }}
            >
              {searching ? (
                hits.length === 0 ? (
                  <p className="wr-search-none">{t("writing.searchNone")}</p>
                ) : (
                  <div className="wr-tree-hits">
                    {hits.map((hit) => {
                      const node = byId.get(hit.id);
                      if (!node) return null;
                      return (
                        <button
                          key={hit.id}
                          type="button"
                          className="wr-tree-hit"
                          onClick={() => {
                            setQuery("");
                            openPage(node.id);
                          }}
                        >
                          <span className="wr-tree-hit-title" title={node.title.trim() || t("writing.untitled")}>
                            {node.title.trim() || t("writing.untitled")}
                          </span>
                          {hit.snippet && (
                            <span className="wr-tree-hit-snippet">
                              {hit.snippet.slice(0, hit.at)}
                              <mark>{hit.snippet.slice(hit.at, hit.at + hit.len)}</mark>
                              {hit.snippet.slice(hit.at + hit.len)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )
              ) : (
                <>
                  {/* The header is just the name and the drop target. Creating lives in a light row inside the
                     tree: the gesture reads as "add a page", not as an action bubble. */}
                  <div className="wr-tree-roothead">
                    <button
                      type="button"
                      className={`wr-tree-root${dropId === null && canDrop(null) ? " dropping" : ""}`}
                      aria-current={!currentFolder && !selectedId ? "page" : undefined}
                      onClick={() => goTo(null)}
                      onDragOver={(e) => {
                        if (!canDrop(null)) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        setDropId(null);
                      }}
                      onDragLeave={() => setDropId(undefined)}
                      onDrop={(e) => {
                        if (!canDrop(null)) return;
                        e.preventDefault();
                        treeDrag.onDrop(null);
                      }}
                    >
                      {t("writing.title")}
                    </button>
                  </div>

                  {all.length === 0 && <p className={styles.proposal}>{t("writing.proposal")}</p>}
                  <div className="wr-tree-new" data-empty={all.length === 0 ? "1" : undefined}>
                    <button type="button" className="wr-tree-new-page" onClick={() => startPage(null)}>
                      <span aria-hidden>+</span>
                      {t("writing.newPage")}
                    </button>
                    <button
                      type="button"
                      className="wr-tree-new-page"
                      aria-expanded={createKind === "folder" && createParentId === null}
                      onClick={() => startFolder(null)}
                    >
                      <span aria-hidden>+</span>
                      {t("writing.newFolder")}
                    </button>
                  </div>
                  {renderCreate(null)}

                  {pinnedPages.length > 0 && (
                    <section className="wr-tree-pinned" aria-label={t("writing.pinned")}>
                      <p className="wr-tree-pinned-head">{t("writing.pinned")}</p>
                      {pinnedPages.map((page) => {
                        const name = page.title.trim() || t("writing.untitled");
                        return (
                          <div key={page.id} className="wr-tree-pinned-row">
                            <button
                              type="button"
                              className="wr-tree-pinned-open"
                              title={name}
                              onClick={() => openPage(page.id)}
                            >
                              <span className="wr-tree-icon">
                                <PageGlyph />
                              </span>
                              <span className="wr-tree-label">{name}</span>
                            </button>
                            <button
                              type="button"
                              className="wr-tree-pinned-remove"
                              aria-label={`${t("writing.unpin")} · ${name}`}
                              title={t("writing.unpin")}
                              onClick={() => pins.toggle(page.id)}
                            >
                              <span aria-hidden>×</span>
                            </button>
                          </div>
                        );
                      })}
                    </section>
                  )}

                  <TreeBranch
                    all={all}
                    parentId={null}
                    depth={0}
                    expanded={expanded}
                    onToggle={toggleExpanded}
                    selectedId={selectedId}
                    onOpenPage={openPage}
                    onAddInside={startPage}
                    renderCreate={renderCreate}
                    renderMenu={renderRowMenu}
                    drag={treeDrag}
                    linkedAreaOf={linkedAreaOf}
                  />

                  {/* Branches another account shared with me: its own section, outside my tree (#6). Now it is a
                     real TREE, not a list of flat buttons: what exists inside the shared branch (including what
                     the invitee creates there) was only reachable by opening the root and guessing. They do not
                     take part in dragging: their structure belongs to the origin account. */}
                  {sharedRoots.length > 0 && (
                    <div className="wr-tree-shared">
                      <p className="wr-tree-shared-head">{t("noteShare.sharedWithMe")}</p>
                      <TreeBranch
                        all={all}
                        parentId={null}
                        roots={sharedRoots}
                        depth={0}
                        expanded={expanded}
                        onToggle={toggleExpanded}
                        selectedId={selectedId}
                        onOpenPage={openPage}
                        onAddInside={startPage}
                        renderCreate={renderCreate}
                        renderMenu={renderRowMenu}
                        drag={semDrag}
                        linkedAreaOf={() => null}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>
      )}

      {mostraPainel && (
        <div className="wr-pane">
          <FirstActionGuide kind="note" />
          {openPageNode ? (
            <PageEditor
              key={openPageNode.id}
              page={openPageNode}
              crumbs={chainOf(byId, editorHome)}
              insideCount={countInside(all, openPageNode.id)}
              // Only the page seeded by the app is disposable, and not even it if it already has something inside
              // (DELETE cascades: discarding the parent would take the children along).
              discardIfEmpty={openPageNode.id === semeadaId.current && countInside(all, openPageNode.id) === 0}
              // On phones "←" returns to the TREE (where one came from, and the previous screen in the stack). On
              // desktop it still goes up one level.
              onBack={() => {
                if (narrow) setSelectedId(null);
                else if (openPageNode.parent_id) openPage(openPageNode.parent_id);
                else goTo(null);
              }}
              backDest={narrow ? t("writing.title") : undefined}
              narrow={narrow}
              navigationControl={
                !narrow && (
                  <button
                    type="button"
                    className={styles.navigationToggle}
                    aria-expanded={!treeHidden}
                    aria-controls="writing-navigation"
                    title={
                      treeHidden
                        ? t("writing.showPages", "Mostrar páginas")
                        : t("writing.hidePages", "Recolher páginas")
                    }
                    aria-label={
                      treeHidden
                        ? t("writing.showPages", "Mostrar páginas")
                        : t("writing.hidePages", "Recolher páginas")
                    }
                    onClick={() => setTreeCollapsed((collapsed) => !collapsed)}
                  >
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      aria-hidden="true"
                    >
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <path d="M9 4v16" />
                    </svg>
                    {t("writing.pages", "Páginas")}
                  </button>
                )
              }
              onGo={(id) => {
                if (id) openPage(id);
                else goTo(null);
              }}
              onOpenPage={openPage}
              onCreatePage={() => createPage(openPageNode.id, false)}
              pageTitles={pageTitles}
            />
          ) : (
            // On desktop, the writing space also offers a starting point when there is no selection. On phones,
            // with no open page, the tree takes the screen.
            <div className={`wr-pane-idle ${styles.empty}`}>
              <h1>{t("writing.title")}</h1>
              <p>{t("writing.choosePage", "Escolha uma página ou comece uma nova.")}</p>
              <button
                type="button"
                className={styles.newPage}
                disabled={create.isPending}
                onClick={() => startPage(null)}
              >
                <span aria-hidden="true">+</span> {t("writing.newPage")}
              </button>
              {create.isError && (
                <div role="alert">
                  <p>{t("first.saveError")}</p>
                  <button type="button" onClick={() => create.reset()}>
                    {t("common.retry")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

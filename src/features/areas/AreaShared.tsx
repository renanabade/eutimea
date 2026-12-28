// src/features/areas/AreaShared.tsx: pieces shared between the hub (/areas) and the category page
// (/areas/$categoryId): color picker, essentialist gallery, creation modal and the source row. Moved 1:1 from
// AreasPage in the hub+page rework (2026-07-03), with no logic change.

import { Select } from "@/components/Select";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./areas.module.css";
import workspace from "./workspace.module.css";
import { useTranslation } from "react-i18next";
import { swatchLabel } from "@/lib/colorName";
import { Link, useNavigate, type LinkProps } from "@tanstack/react-router";
import { SHAREABLE_TYPES, type SourceType } from "@shared/types";
import { GALLERY, type GalleryEntry } from "@shared/templates";
import { isRetiredSource } from "@shared/retiredTools";
import {
  useSources,
  useCreateSource,
  useCreateFromTemplate,
  useUpdateSource,
  useDeleteSource,
  useUpdateItem,
  type SourceWithItems,
} from "@/lib/sources";
import { useSourceLinks } from "@/features/source/SourceLinks";
import { SharePanel } from "@/features/source/SharePanel";
import { useCategories } from "@/lib/categories";
import { useActiveScenario, matchScenario } from "@/lib/scenarios";
import { SourceIcon } from "@/components/SourceIcon";
import { ObjectMenu } from "@/components/ObjectMenu";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { RoutineMover } from "./ScenarioBar";
import { useModalA11y } from "@/lib/useModalA11y";

// THE SHELF: pieces of the Areas button screen ("Shelf" direction, 2026-07-13). Areas stopped being "lists inside
// categories" and became a screen of BUTTONS: each button is a FOLDER (opens the area page) or a SHORTCUT/SOURCE
// (opens the source page directly). Editorial form (monumental header, cards with a colored ribbon, a whisper of
// the real content) borrowed from the firelink prototype, dressed in eutimea tokens.

/**
 * FOLDER glyph: thin, sober stroke. Categories belong to the user (free name/color), so the folder has no domain
 * icon: identity comes from the colored ribbon + the name.
 */
export function FolderGlyph({ size = 23 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 6.6a2 2 0 0 1 2-2h3.3a2 2 0 0 1 1.5.7l1 1.1a2 2 0 0 0 1.5.7h5.7a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

/** Whisper of a source's real content: the first titles, user data (never t()). */
export function sourceWhisper(src: SourceWithItems): string | null {
  const titles = src.items
    .filter((i) => !i.hidden && i.kind !== "anchor" && i.title.trim() !== "")
    .slice(0, 3)
    .map((i) => i.title);
  return titles.length > 0 ? titles.join(" · ") : null;
}

/**
 * Monumental header (stem+gem → eyebrow → Cinzel Decorative title → gem rule → date). `accent` tints the gem/stem
 * with the context color (the accent at the root, the folder color inside the area).
 */
export function AreaHeader({
  eyebrow,
  title,
  sub,
  date,
  accent,
  small,
  area,
}: {
  eyebrow: string;
  title: string;
  sub?: string;
  date?: string;
  accent?: string;
  small?: boolean;
  area?: boolean;
}) {
  const style = accent
    ? ({ "--hd": accent, "--hd-glow": `color-mix(in srgb, ${accent} 26%, transparent)` } as CSSProperties)
    : undefined;
  return (
    <header className={`eut-ax-header${area ? " is-area" : ""} eut-ax-a1`} style={style}>
      <div className="eut-ax-eyebrow">{eyebrow}</div>
      <h1 className={`eut-ax-title eut-type-page-title${small ? " is-sm" : ""}`}>{title}</h1>
      {sub && <p className="eut-ax-sub">{sub}</p>}
      <div className="eut-ax-rule" aria-hidden="true">
        <i />
        <i />
      </div>
      {date && <p className="eut-ax-date">{date}</p>}
    </header>
  );
}

/** Section head: small caps + short dash. */
export function AreaSectionHead({ title, sub, accent }: { title: string; sub?: ReactNode; accent?: string }) {
  const style = accent ? ({ "--hd": accent } as CSSProperties) : undefined;
  return (
    <div className="eut-ax-sechead" style={style}>
      <span className="eut-ax-sectitle">{title}</span>
      {sub && <span className="eut-ax-secsub">{sub}</span>}
    </div>
  );
}

/**
 * THE BUTTON CARD. One of two roles, told apart by SHAPE (3B, product decision 2026-07-18):
 *  - folder → folder body: TAB at the top + stacked volumes + folder icon in the frame.
 *  - source → plain card with content preview and a quiet ↗ (the 11px "FOLDER/SHORTCUT" badge was removed: it
 *    collided with titles on mobile and did not survive a glance).
 * `kindLabel` still exists for the screen reader (aria); `badge` = extra visible text (e.g. the OWNER'S NAME on a
 * shared source). `menu` = the management "⋯", ALWAYS visible, resting on the card corner (outside the link:
 * opening the menu never navigates). The Edit mode was removed here (2026-07-25): the action lives on the object,
 * one tap, no screen state.
 */
export function AreaCard({
  kind,
  kindLabel,
  badge,
  name,
  whisper,
  color,
  icon,
  to,
  params,
  search,
  menu,
  dim,
}: {
  kind: "folder" | "source";
  kindLabel: string;
  badge?: string | null;
  name: string;
  whisper?: string | null;
  color: string;
  icon: ReactNode;
  to?: string;
  params?: Record<string, string>;
  search?: Record<string, string>;
  menu?: ReactNode;
  dim?: boolean;
}) {
  const { t } = useTranslation();
  const cls = `eut-ax-card${kind === "folder" ? " is-folder" : ""}${dim ? " is-dim" : ""}`;
  const style = { "--cat-color": color } as CSSProperties;
  // A blank name becomes a HOLLOW card: just the icon, nothing to read or recognize. The name can arrive empty via
  // API, via a copy or by a member's hand; with a label the card is again an object that can be opened, renamed and
  // deleted.
  const nomeVisivel = name.trim() || t("tasks.untitled");
  // dynamic `to` escapes the router's typed union; params and search match at runtime.
  const destination = { to, params, search } as unknown as LinkProps;
  const card = (
    <Link {...destination} className={cls} style={style} aria-label={`${kindLabel} · ${nomeVisivel}`}>
      <span className="eut-ax-card-icon" aria-hidden="true">
        {icon}
      </span>
      {kind === "source" && badge && (
        <span className="eut-ax-card-kind" aria-hidden="true">
          {badge}
        </span>
      )}
      <span className="eut-ax-card-name" data-untitled={name.trim() ? undefined : "1"}>
        {nomeVisivel}
      </span>
      {whisper && <span className="eut-ax-card-whisper">{whisper}</span>}
      <span className="eut-ax-card-go" aria-hidden="true">
        →
      </span>
    </Link>
  );
  if (!menu) return card;
  return (
    <div className="eut-ax-cardwrap" style={style}>
      {card}
      <span className="eut-ax-card-menu">{menu}</span>
    </div>
  );
}

/**
 * The "⋯" of a SOURCE: the same menu on the hub (loose source) and on the area page. It closes the two historical
 * holes: RENAMING a source (PATCH always accepted `title`; no screen sent it) and DELETING a loose source (the
 * tools only existed inside a real category).
 */
export function SourceMenu({ source, currentCatId }: { source: SourceWithItems; currentCatId: string | null }) {
  const { t } = useTranslation();
  const categories = useCategories();
  const updateSource = useUpdateSource();
  const deleteSource = useDeleteSource();
  const [shareOpen, setShareOpen] = useState(false);
  const shareable = (SHAREABLE_TYPES as string[]).includes(source.type);
  // A source may have a linked TASK SECTION (the "Tasks" pill inside it, 0020): the tasks live in the canonical
  // board, not in the source. Deleting the source always released the link and kept everything, without asking:
  // whoever had created the list FROM the source saw the tasks survive and read it as a defect. Now the source asks
  // the same thing the section asks: same choice, same home, and "together" still means the trash, not the end.
  const { linkedSectionId, taskSource } = useSourceLinks(source);
  const updateTask = useUpdateItem(taskSource?.id ?? "");
  const linkedTasks =
    linkedSectionId && taskSource
      ? (taskSource.items ?? []).filter((it) => {
          const p = (it.payload ?? {}) as Record<string, unknown>;
          return p.section === linkedSectionId && p.state !== "trashed";
        })
      : [];
  const folders = categories.data ?? [];
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const folderLabel = (folder: (typeof folders)[number]) => {
    const parent = folder.parent_id ? folderById.get(folder.parent_id) : null;
    return parent ? `${parent.name} · ${folder.name}` : folder.name;
  };
  return (
    <>
      <ObjectMenu
        ariaLabel={`${t("areas.options")} · ${source.title}`}
        renameValue={source.title}
        onRename={(name) => updateSource.mutate({ id: source.id, title: name })}
      >
        {(close) => (
          <>
            {shareable && (
              <button
                type="button"
                className="eut-omenu-item"
                role="menuitem"
                onClick={() => {
                  setShareOpen(true);
                  close();
                }}
              >
                {source.shared_role ? t("share.members") : t("share.share")}
              </button>
            )}
            <div className="eut-omenu-row">
              <span className="eut-omenu-rowlabel">{t("areas.moveTo")}</span>
              <Select
                ariaLabel={t("areas.moveTo")}
                value={currentCatId ?? ""}
                options={[
                  { value: "", label: t("areas.uncategorized") },
                  ...folders.map((c) => ({ value: c.id, label: folderLabel(c) })),
                ]}
                onChange={(v) => {
                  const next = v === "" ? null : v;
                  if (next !== currentCatId) {
                    updateSource.mutate({ id: source.id, category_ids: next ? [next] : [] });
                    close();
                  }
                }}
              />
              <span className="eut-omenu-rowlabel">{t("help.noArea")}</span>
            </div>
            <RoutineMover source={source} labeled />
            <button
              type="button"
              className="eut-omenu-item"
              role="menuitem"
              onClick={() => {
                updateSource.mutate({ id: source.id, archived: !source.archived_at });
                close();
              }}
            >
              {t(source.archived_at ? "assistant.run.restore" : "assistant.run.archive")}
            </button>
            <button
              type="button"
              className="eut-omenu-item"
              role="menuitem"
              onClick={() => {
                updateSource.mutate({ id: source.id, hidden: !source.hidden });
                close();
              }}
            >
              {source.hidden ? t("areas.unhide") : t("areas.hide")}
            </button>
            <ConfirmDelete
              wrapClassName="eut-omenu-del"
              label={t("areas.deleteSource")}
              triggerLabel={t("areas.deleteSource")}
              question={linkedTasks.length > 0 ? t("areas.confirmDeleteSourceTasks") : t("areas.confirmDeleteSource")}
              confirmLabel={linkedTasks.length > 0 ? t("tasks.keepTasks") : t("areas.delete")}
              altLabel={
                linkedTasks.length > 0 ? t("tasks.deleteSectionWithTasks", { count: linkedTasks.length }) : undefined
              }
              onAlt={
                linkedTasks.length > 0
                  ? () => {
                      for (const it of linkedTasks) {
                        updateTask.mutate({
                          itemId: it.id,
                          payload: { ...(it.payload ?? {}), section: "", state: "trashed" },
                        });
                      }
                      deleteSource.mutate(source.id);
                      close();
                    }
                  : undefined
              }
              onConfirm={() => {
                deleteSource.mutate(source.id);
                close();
              }}
            />
          </>
        )}
      </ObjectMenu>
      {shareOpen && shareable && <SharePanel source={source} onLeave={() => setShareOpen(false)} />}
    </>
  );
}

/** Ghost card "+ new area / + new source": creation visible, never competing. */
export function AreaGhostCard({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="eut-ax-card is-ghost" onClick={onClick}>
      <span className="eut-ax-plus" aria-hidden="true">
        +
      </span>
      <span className="eut-ax-ghost-lbl">{label}</span>
    </button>
  );
}

// -------- category palette (--cat-1..7) --------
export const CAT_COLORS = [
  "var(--cat-1)",
  "var(--cat-2)",
  "var(--cat-3)",
  "var(--cat-4)",
  "var(--cat-5)",
  "var(--cat-6)",
  "var(--cat-7)",
] as const;

// (the "from scratch"/Advanced mode was removed on 2026-07-25: the gallery is the only door; automatic role types
// such as tasks and calendar are born by themselves through their own portals)

/**
 * The least used color of the palette: a new folder (top-level OR subfolder) is never born gray. Shared by the hub
 * (/areas) and the folder page (/areas/$categoryId): both create folders with the SAME color rule
 * (subfolder/top-folder parity).
 */
export function nextCategoryColor(allCats: { color: string | null }[]): string {
  const used = allCats.map((c) => c.color);
  let best: string = CAT_COLORS[0];
  let bestCount = Infinity;
  for (const c of CAT_COLORS) {
    const n = used.filter((u) => u === c).length;
    if (n < bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return best;
}

export function ColorPicker({ value, onChange }: { value: string | null; onChange: (c: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="eut-color-picker">
      {CAT_COLORS.map((c, i) => (
        <button
          key={c}
          type="button"
          className="eut-color-dot"
          data-active={value === c ? "1" : "0"}
          aria-pressed={value === c}
          style={{ background: c }}
          onClick={() => onChange(c)}
          aria-label={swatchLabel(t, c, i)}
        />
      ))}
    </div>
  );
}

// ESSENTIALIST gallery: a few right areas; variation (workout split) is a choice INSIDE creation (on the page
// itself). A singleton disappears while the source exists.
// 1B (product decision 2026-07-18): the click NO LONGER creates; it opens step 2 (name it, with placeholder +
// example pills + explicit Create). It kills the ghost source of people who were only peeking and the "I created
// running and it became a workout card" (the source is born named). A singleton (Picker/Rhythm) has a canonical
// name and a single role: it still creates directly, as before.
function GalleryPicker({
  categoryId,
  existingTypes,
  initialGalleryId,
  categoryOptions,
  onPendingChange,
  onDone,
}: {
  categoryId: string | null;
  existingTypes: Set<SourceType>;
  initialGalleryId?: string;
  categoryOptions?: { id: string; name: string }[];
  onPendingChange?: (pending: boolean) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const fromTemplate = useCreateFromTemplate();
  const createSource = useCreateSource();
  const pending = fromTemplate.isPending || createSource.isPending;
  const [picked, setPicked] = useState<GalleryEntry | null>(
    () => GALLERY.find((entry) => entry.id === initialGalleryId && !entry.singleton && !isRetiredSource(entry)) ?? null,
  );
  const [name, setName] = useState("");
  const [selectedCategory, setSelectedCategory] = useState(categoryId ?? "");
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const categoryLabelId = useId();

  // categoryId null = create LOOSE at the root (shortcut): category_ids: []
  const cats = selectedCategory ? [selectedCategory] : [];
  // The Rhythm is born in its own tab. NOW is a single card: it disappears from the gallery while it exists.
  const visible = GALLERY.filter(
    (g) => !isRetiredSource(g) && g.type !== "rhythm" && !(g.singleton && existingTypes.has(g.type)),
  );

  // Title frozen in the user's language (D17, CONTRACTS §8): what the person typed (required in step 2) or, for a
  // singleton, which creates directly, the localized label, resolved NOW and stored verbatim. Never re-translated
  // afterwards.
  const finish = async (g: GalleryEntry, resolvedTitle: string) => {
    if (g.type === "reading_list") {
      onDone();
      void navigate({ to: "/reading" });
      return;
    }
    if (pending || running.current) return;
    running.current = true;
    onPendingChange?.(true);
    setFailed(false);
    try {
      let newId: string | null = null;
      if (g.template) {
        const res = await fromTemplate.mutateAsync({
          template_id: g.template,
          title: resolvedTitle,
          category_ids: cats,
        });
        newId = res.source.id;
      } else {
        const res = await createSource.mutateAsync({
          title: resolvedTitle,
          type: g.type,
          // Workout is born "empty" and flagged for the guided setup (modality → split) on the page.
          ...(g.type === "workout" ? { config: { setup: "pending" } } : {}),
          category_ids: cats,
        });
        newId = res.source.id;
      }
      onDone();
      // Creating TAKES YOU STRAIGHT to the created thing: the person sees what was born and starts filling it in
      // (each source's empty state teaches there). The Picker lives in /now (it has no page of its own).
      if (newId) {
        if (g.type === "picker") void navigate({ to: "/now" });
        else void navigate({ to: "/source/$sourceId", params: { sourceId: newId } });
      }
    } catch {
      setFailed(true);
    } finally {
      running.current = false;
      onPendingChange?.(false);
    }
  };

  const pick = (g: GalleryEntry) => {
    if (g.type === "reading_list") {
      onDone();
      void navigate({ to: "/reading" });
      return;
    }
    if (g.singleton) {
      void finish(g, t(`areas.gallery.${g.id}.label`));
      return;
    }
    setPicked(g);
    setName("");
    setFailed(false);
  };

  // The house selector, as in the rest of the app: the native <select> brought the orange focus and the Android
  // wheel.
  const chooseArea = categoryOptions && (
    <div className={workspace.galleryArea}>
      <span id={categoryLabelId}>{t("areas.title")}</span>
      <Select
        ariaLabel={t("areas.title")}
        value={selectedCategory}
        disabled={pending}
        onChange={setSelectedCategory}
        options={[
          { value: "", label: t("areas.manage.unassigned") },
          ...categoryOptions.map((area) => ({ value: area.id, label: area.name })),
        ]}
      />
    </div>
  );

  // ── step 2: the type became the header; name with placeholder (accepts an example or type your own) ──
  if (picked) {
    const examples = t(`areas.gallery.${picked.id}.examples`).split("|").filter(Boolean);
    return (
      <div className="eut-tpl-step2">
        {chooseArea}
        <div className="eut-tpl-step2-head">
          <span className="eut-tpl-icon">
            <SourceIcon type={picked.type} />
          </span>
          <span className="eut-tpl-step2-type">{t(`areas.gallery.${picked.id}.label`)}</span>
          <span className="eut-tpl-blurb">{t(`areas.gallery.${picked.id}.blurb`)}</span>
        </div>
        <label className="eut-tpl-step2-q" htmlFor="eut-tpl-name">
          {t("areas.create2.q")}
        </label>
        <input
          id="eut-tpl-name"
          autoFocus
          className="eut-hub-new-input"
          value={name}
          maxLength={160}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
          placeholder={examples[0] ?? ""}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim()) void finish(picked, name.trim());
          }}
        />
        {examples.length > 0 && (
          <div className="eut-tpl-chips">
            {examples.map((ex) => (
              <button
                key={ex}
                type="button"
                disabled={pending}
                className="eut-tpl-chip"
                data-active={name === ex ? "1" : "0"}
                onClick={() => setName(ex)}
              >
                {ex}
              </button>
            ))}
          </div>
        )}
        <div className="eut-tpl-step2-actions">
          <button
            type="button"
            className="eut-hub-new-submit"
            disabled={!name.trim() || pending}
            onClick={() => void finish(picked, name.trim())}
          >
            {t("areas.create")}
          </button>
          <button
            type="button"
            disabled={pending}
            className="eut-tpl-step2-back"
            onClick={() => {
              setPicked(null);
              setFailed(false);
            }}
          >
            {t("areas.create2.back")}
          </button>
        </div>
        {failed && <p role="alert">{t("first.saveError")}</p>}
      </div>
    );
  }

  return (
    <>
      {chooseArea}
      <div className="eut-tpl-grid">
        {visible.map((g) => (
          <button key={g.id} type="button" className="eut-tpl-card" disabled={pending} onClick={() => pick(g)}>
            <span className="eut-tpl-icon">
              <SourceIcon type={g.type} />
            </span>
            <span className="eut-tpl-name">{t(`areas.gallery.${g.id}.label`)}</span>
            <span className="eut-tpl-blurb">{t(`areas.gallery.${g.id}.blurb`)}</span>
          </button>
        ))}
      </div>
      {failed && <p role="alert">{t("first.saveError")}</p>}
    </>
  );
}

// Creation modal: ONLY the gallery (the "Advanced" tab was removed on 2026-07-25 by product decision: the user does
// not want many options; it must be usable without thinking). The gallery covers everything created by hand; Tasks
// and Calendar are born by themselves through the portals.
//
// S4 (2026-07-18): closing via Cancel/Esc/outside click does NOT scroll the page: the backdrop is `position:
// fixed`. `useModalA11y` (the same hook as EventDialog) traps focus inside while the modal exists and returns it to
// the trigger on unmount.
export function NewSourceForm({
  categoryId,
  categoryName,
  initialGalleryId,
  categoryOptions,
  onDone,
}: {
  // categoryId null = create LOOSE at the root of Areas (the shortcut, product decision 2026-07-13)
  categoryId: string | null;
  categoryName?: string;
  initialGalleryId?: string;
  categoryOptions?: { id: string; name: string }[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const sources = useSources();
  const activeScenario = useActiveScenario();
  const [pending, setPending] = useState(false);
  const close = () => {
    if (!pending) onDone();
  };
  const dialogRef = useModalA11y<HTMLDivElement>(close);
  const titleId = useId();

  // A singleton disappears while it exists in the active routine; global types keep the global scope. Singleton
  // dedupe counts only OWN sources: a singleton SHARED with me (e.g. my partner's calendar/tasks) does not stop me
  // from creating mine (the member is not its owner).
  const existingTypes = new Set<SourceType>(
    (sources.data ?? [])
      .filter((s) => s.shared_role !== "member" && matchScenario(s, activeScenario))
      .map((s) => s.type as SourceType),
  );

  return createPortal(
    <div className={`${styles.page} eut-modal-backdrop`} onClick={close}>
      <div
        ref={dialogRef}
        className="eut-modal"
        role="dialog"
        aria-modal="true"
        aria-busy={pending}
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {categoryName && <div className="eut-modal-eyebrow">{t("areas.addIn", { name: categoryName })}</div>}
        <h2 className="eut-modal-title" id={titleId}>
          {t("areas.modalTitle")}
        </h2>
        <p className="eut-modal-text">{t("areas.modalText")}</p>

        <div className="eut-hub-new-form">
          <GalleryPicker
            categoryId={categoryId}
            existingTypes={existingTypes}
            initialGalleryId={initialGalleryId}
            categoryOptions={categoryOptions}
            onPendingChange={setPending}
            onDone={onDone}
          />
        </div>

        <button type="button" disabled={pending} className="eut-modal-cancel" onClick={close}>
          {t("areas.cancel")}
        </button>
      </div>
    </div>,
    document.body,
  );
}

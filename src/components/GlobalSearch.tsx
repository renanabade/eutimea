// src/components/GlobalSearch.tsx: app-wide search (Ctrl/⌘K, sidebar or the mobile magnifier). Searches only what
// the client already has decrypted: app destinations, sources, Areas, source items and Notebook pages
// (Reading was removed in the redesign, shared/retiredTools.ts). Nothing goes to the server and no text written by the person
// goes through t(). Opening a result only navigates; it writes nothing.

import { displaySourceTitle } from "@/lib/sourceTitle";
import { useDeferredValue, useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { foldSimple } from "@shared/text";
import { useUIStore } from "@/lib/store";
import { useSources } from "@/lib/sources";
import { useCategories } from "@/lib/categories";
import { useNotePages } from "@/lib/writing";
import { buildIndex, searchPages } from "@/features/writing/search";
import { isRetiredSource } from "@shared/retiredTools";
import { useModalA11y } from "@/lib/useModalA11y";
import { useMediaQuery } from "@/lib/useMediaQuery";
import "./GlobalSearch.css";

type Group = "go" | "places" | "items" | "pages";
interface Result {
  id: string;
  group: Group;
  title: string;
  detail?: string;
  open: () => void;
}

const PER_GROUP = 6;
const GROUPS: Group[] = ["go", "places", "items", "pages"];

/**
 * Secondary text only when it says something beyond the title ("Shopping" under "Market", not "Studies" under
 * "Studies").
 */
function distinct(detail: string, title: string): string | undefined {
  return foldSimple(detail.trim()) === foldSimple(title.trim()) ? undefined : detail;
}

/** Notebook excerpt without the markup (#, **, >, `) the body keeps in markdown. */
function plainSnippet(snippet: string): string {
  return snippet
    .replace(/[#*_`>~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 0 = starts with the term (by word), 1 = contains, -1 = no match. */
function rank(text: string, folded: string): number {
  const value = foldSimple(text);
  const at = value.indexOf(folded);
  if (at < 0) return -1;
  return at === 0 || /\s/.test(value[at - 1] ?? "") ? 0 : 1;
}

/** Global shortcut and mounting: the layer only loads data while open. */
export function GlobalSearch() {
  const open = useUIStore((s) => s.searchOpen);
  const setOpen = useUIStore((s) => s.setSearchOpen);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(!useUIStore.getState().searchOpen);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);
  return open ? <SearchDialog onClose={() => setOpen(false)} /> : null;
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  // The keyboard shortcut only applies where there is a keyboard and mouse; on mobile the hint says nothing.
  const hasKeyboard = useMediaQuery("(hover: hover) and (pointer: fine)");
  const navigate = useNavigate();
  const ref = useModalA11y<HTMLDivElement>(onClose);
  const listId = useId();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [active, setActive] = useState(0);
  const sources = useSources().data;
  const categories = useCategories().data;
  const pages = useNotePages().data;
  const pageIndex = useMemo(() => buildIndex(pages ?? []), [pages]);

  const go = (to: string, search?: Record<string, string>) => () => {
    onClose();
    void navigate({ to: to as "/", ...(search ? { search: search as never } : {}) });
  };

  const results = useMemo<Result[]>(() => {
    const folded = foldSimple(deferred.trim());
    if (!folded) return [];
    const ranked: (Result & { score: number })[] = [];
    const push = (score: number, result: Result) => {
      if (score >= 0) ranked.push({ ...result, score });
    };

    const destinations: [string, string][] = [
      ["/", t("nav.today")],
      ["/rhythm", t("nav.rhythm")],
      ["/tasks", t("nav.tasks")],
      ["/calendar", t("nav.calendar")],
      ["/writing", t("writing.title")],
      ["/areas", t("nav.areas")],
      ["/statistics", t("progress.title")],
      ["/now", t("nav.now")],
      ["/settings", t("nav.settings")],
    ];
    for (const [to, label] of destinations)
      push(rank(label, folded), { id: `go:${to}`, group: "go", title: label, open: go(to) });

    const visibleSources = (sources ?? []).filter(
      (source) => !source.hidden && !source.archived_at && !isRetiredSource(source),
    );
    for (const source of visibleSources) {
      const typeName = t(`source.type.${source.type}`);
      const byTitle = rank(source.title, folded);
      const byType = rank(typeName, folded);
      const score = byTitle >= 0 ? byTitle : byType >= 0 ? byType + 1 : -1;
      push(score, {
        id: `source:${source.id}`,
        group: "places",
        title: displaySourceTitle(source, t),
        detail: distinct(typeName, displaySourceTitle(source, t)),
        open: go(`/source/${source.id}`),
      });
    }
    for (const type of ["shopping"] as const) {
      const label = t(`source.type.${type}`);
      const score = rank(label, folded);
      if (score < 0 || visibleSources.some((source) => source.type === type)) continue;
      push(score + 1, { id: `go:${type}`, group: "go", title: label, detail: t("nav.areas"), open: go("/areas") });
    }
    for (const area of categories ?? []) {
      if (area.hidden) continue;
      push(rank(area.name, folded), {
        id: `area:${area.id}`,
        group: "places",
        title: area.name,
        detail: t("nav.areas"),
        open: go(`/areas/${area.id}`),
      });
    }
    // A subject lives in the Studies config, not among its items.
    for (const source of visibleSources) {
      if (source.type !== "planner" || !Array.isArray(source.config.disciplines)) continue;
      for (const { key, label } of source.config.disciplines as { key?: unknown; label?: unknown }[]) {
        if (typeof key !== "string" || typeof label !== "string") continue;
        push(rank(label, folded), {
          id: `discipline:${source.id}:${key}`,
          group: "places",
          title: label,
          detail: source.title,
          open: go(`/source/${source.id}`),
        });
      }
    }
    for (const source of visibleSources) {
      if (source.type === "calendar") continue;
      for (const item of source.items) {
        if (item.hidden || !item.title.trim()) continue;
        push(rank(item.title, folded), {
          id: `item:${item.id}`,
          group: "items",
          title: item.title,
          detail: source.title,
          open: go(`/source/${source.id}`),
        });
      }
    }

    const byId = new Map((pages ?? []).map((page) => [page.id, page]));
    for (const hit of searchPages(pageIndex, deferred, PER_GROUP * 2)) {
      const page = byId.get(hit.id);
      if (!page) continue;
      push(hit.inTitle ? 0 : 1, {
        id: `page:${page.id}`,
        group: "pages",
        title: page.title.trim() || t("tasks.untitled"),
        detail: plainSnippet(hit.snippet) || undefined,
        open: go("/writing", page.kind === "folder" ? { folder: page.id } : { page: page.id }),
      });
    }

    return GROUPS.flatMap((group) =>
      ranked
        .filter((result) => result.group === group)
        .sort((a, b) => a.score - b.score || a.title.localeCompare(b.title))
        .slice(0, PER_GROUP),
    );
    // `go` changes on every render, but depends only on navigation.
  }, [deferred, sources, categories, pages, pageIndex, t]);

  useEffect(() => {
    setActive(0);
  }, [deferred]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!results.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => (i + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => (i - 1 + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      results[active]?.open();
    }
  };
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  const groupLabel = (group: Group) => (group === "pages" ? t("writing.title") : t(`search.group.${group}`));
  const trimmed = query.trim();
  return createPortal(
    <div className="eut-search-backdrop" onClick={onClose}>
      <div
        ref={ref}
        className="eut-search"
        role="dialog"
        aria-modal="true"
        aria-label={t("search.title")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="eut-search-field">
          <SearchGlyph />
          <input
            autoFocus
            type="search"
            value={query}
            placeholder={t("search.placeholder")}
            aria-label={t("search.title")}
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={listId}
            aria-activedescendant={results.length ? `${listId}-${active}` : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="eut-search-close" onClick={onClose}>
            {t("common.cancel")}
          </button>
        </div>
        <div className="eut-search-results" id={listId} role="listbox" aria-label={t("search.title")}>
          {!trimmed && (
            <p className="eut-search-note">
              {t("search.hint")}
              {hasKeyboard ? " " + t("search.shortcutHint") : ""}
            </p>
          )}
          {trimmed && deferred.trim() === trimmed && results.length === 0 && (
            <p className="eut-search-note" role="status">
              {t("search.empty", { query: trimmed })}
            </p>
          )}
          {GROUPS.map((group) => {
            const inGroup = results
              .map((result, index) => ({ result, index }))
              .filter(({ result }) => result.group === group);
            if (!inGroup.length) return null;
            return (
              <div key={group} role="group" aria-label={groupLabel(group)} className="eut-search-group">
                <div className="eut-search-group-label" aria-hidden="true">
                  {groupLabel(group)}
                </div>
                {inGroup.map(({ result, index }) => (
                  <div
                    key={result.id}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === active}
                    className="eut-search-option"
                    data-active={index === active ? "1" : "0"}
                    onMouseMove={() => setActive(index)}
                    onClick={result.open}
                  >
                    <span className="eut-search-option-title">{result.title}</span>
                    {result.detail && <span className="eut-search-option-detail">{result.detail}</span>}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function SearchGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </svg>
  );
}

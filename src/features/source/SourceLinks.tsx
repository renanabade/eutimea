// SourceLinks: the two links of a SOURCE: Notebook and Tasks.
//
// Product decision (2026-07-26): clicking into a source such as Workout should show a task icon and a notebook icon
// to link them; Areas do not get their own, only the source, to reduce the number of options and avoid making the
// user stop and choose. So the CREATE door lives HERE and only here.
//
// Two states, one tap each:
//   no link → quiet button. Tap: creates (Notebook folder / Tasks section named after the source), links it and
//   TAKES you there. No form, no "link to which?".
//   linked → the same button becomes the shortcut (active, with ↗). Idempotent: never creates two.
//
// It is not a state action like "In Today"/"Pin to top" (which stay in the header): these are PLACES. That is why
// they live in their own row right below: different grammar, different line.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useSources, useCreateSource, useUpdateSource } from "@/lib/sources";
import { useNotePages } from "@/lib/writing";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { PenGlyph } from "@/components/PenGlyph";
import { SourceIcon } from "@/components/SourceIcon";
import type { NotePage } from "@shared/types";
import { newClientSectionId, type TaskSection } from "@/features/tasks/sectionId";
import { PRINCIPAL_TASK_SECTION_ID } from "@/features/tasks/principalSection";
import { primaryTaskSource } from "@/features/tasks/primary";
import { useActiveScenario } from "@/lib/scenarios";

type LinkableSource = { id: string; title: string; type: string; shared_role?: string };

/**
 * Finds the links of THIS source. Notebook: `source_id` column (0020). Tasks: sibling map
 * `config.section_source_links[<section id>] = <source_id>` (JSON, no migration; 0025: keyed by ID, it used to be
 * by name). The lookup is by VALUE (id), so renaming the source does not orphan the link (same guard as the area
 * link).
 */
export function useSourceLinks(source: LinkableSource) {
  const notePages = useNotePages();
  const sources = useSources();
  const activeScenario = useActiveScenario();

  const linkedFolder =
    (notePages.data ?? []).find(
      (p) =>
        p.kind === "folder" &&
        (p as NotePage & { source_id?: string | null }).source_id === source.id &&
        p.shared_role !== "member",
    ) ?? null;

  // the PRIMARY board: the same one /tasks finds or creates (the rule lives in features/tasks/primary.ts). It must
  // be the ACTIVE routine's: linking a source created the section in Routine 1's board even with another routine
  // active, and the person was taken to a section that did not exist in their view.
  const taskSource = primaryTaskSource(sources.data, activeScenario);
  const links = (taskSource?.config.section_source_links ?? {}) as Record<string, string>;
  const sections: TaskSection[] = Array.isArray(taskSource?.config.sections)
    ? (taskSource!.config.sections as unknown[]).filter(
        (s): s is TaskSection => !!s && typeof s === "object" && typeof (s as TaskSection).id === "string",
      )
    : [];
  // linkedSectionId is the ID (never shown): only used to persist the board filter (below).
  const linkedSectionId =
    Object.keys(links).find((id) => links[id] === source.id && sections.some((s) => s.id === id)) ?? null;

  return { linkedFolder, linkedSectionId, taskSource };
}

export function SourceLinks({ source }: { source: LinkableSource }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: me } = useAuth();
  const createSource = useCreateSource();
  const updateSource = useUpdateSource();
  const { linkedFolder, linkedSectionId, taskSource } = useSourceLinks(source);
  const [busy, setBusy] = useState(false);

  // a branch from another account is not mine to link (the link would point outside)
  if (source.shared_role === "member") return null;
  // linking a source to itself means nothing: the board does not link Tasks, the text notebook does not link
  // Notebook. The button disappears instead of showing inert. The Notebook was removed in the redesign
  // (shared/retiredTools.ts): only the Tasks link remains.
  const showCaderno = false;
  const showTarefas = source.type !== "tasks";
  if (!showCaderno && !showTarefas) return null;

  const goCaderno = async () => {
    if (busy) return;
    if (linkedFolder) {
      void navigate({ to: "/writing", search: { folder: linkedFolder.id } });
      return;
    }
    setBusy(true);
    try {
      // folder name = source name (user data, never t()). The link travels in the raw body and the worker checks
      // ownership of the source (§9).
      const res = await api.post<{ page: NotePage }>("/writing", {
        kind: "folder",
        title: source.title,
        source_id: source.id,
      });
      await qc.invalidateQueries({ queryKey: ["note_pages"] });
      void navigate({ to: "/writing", search: { folder: res.page.id } });
    } finally {
      setBusy(false);
    }
  };

  const goTarefas = async () => {
    if (busy) return;
    const openBoard = (sectionId: string) => {
      // opens ALREADY filtered on the section: "opens straight into its list", not the whole board. Same key as
      // usePersistedChoice in TasksBoard (eut:<key>:<account>). 0025: the persisted value is the ID
      // (payload.section/sectionFilter became ids, never names).
      try {
        localStorage.setItem(`eut:tasks_section_filter:${me?.id ?? "anon"}`, sectionId);
      } catch {
        /* private mode */
      }
      void navigate({ to: "/tasks" });
    };
    if (linkedSectionId) {
      openBoard(linkedSectionId);
      return;
    }
    setBusy(true);
    try {
      let board = taskSource;
      if (!board) {
        const res = await createSource.mutateAsync({
          type: "tasks",
          title: t("tasks.defaultTitle"),
          category_ids: [],
          config: { sections: [{ id: PRINCIPAL_TASK_SECTION_ID, label: t("tasks.principalSection") }] },
        });
        board = res.source;
      }
      const links = (board.config.section_source_links ?? {}) as Record<string, string>;
      const secs: TaskSection[] = Array.isArray(board.config.sections)
        ? (board.config.sections as unknown[]).filter(
            (s): s is TaskSection => !!s && typeof s === "object" && typeof (s as TaskSection).id === "string",
          )
        : [];
      const name = source.title; // user data, never i18n
      const existing = secs.find((s) => s.label === name);
      const sectionId = existing?.id ?? newClientSectionId();
      await updateSource.mutateAsync({
        id: board.id,
        config: {
          ...board.config,
          sections: existing ? secs : [...secs, { id: sectionId, label: name }],
          section_source_links: { ...links, [sectionId]: source.id },
        },
      });
      openBoard(sectionId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="src-links">
      {showCaderno && (
        <button
          type="button"
          className={`src-link${linkedFolder ? " is-linked" : ""}`}
          disabled={busy}
          title={linkedFolder ? t("sourceLink.cadernoOpen") : t("sourceLink.cadernoNew")}
          aria-label={linkedFolder ? t("sourceLink.cadernoOpen") : t("sourceLink.cadernoNew")}
          onClick={() => void goCaderno()}
        >
          <PenGlyph size={18} />
        </button>
      )}
      {showTarefas && (
        <button
          type="button"
          className={`src-link${linkedSectionId ? " is-linked" : ""}`}
          disabled={busy}
          title={linkedSectionId ? t("sourceLink.tarefasOpen") : t("sourceLink.tarefasNew")}
          aria-label={linkedSectionId ? t("sourceLink.tarefasOpen") : t("sourceLink.tarefasNew")}
          onClick={() => void goTarefas()}
        >
          <SourceIcon type="tasks" size={18} />
        </button>
      )}
    </div>
  );
}

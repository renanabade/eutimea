// Notebook folder of ONE subject. The Studies source already links to a folder (SourceLinks); each subject gets its
// own folder inside it, and the subject keeps only that folder's id (`disciplines[].notebook`).
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { NotePage } from "@shared/types";
import { useMutatePlannerConfig, type SourceWithItems } from "@/lib/sources";
import { useCreateNotePage, useNotePages } from "@/lib/writing";

interface Subject {
  key: string;
  label: string;
  notebook?: string;
}

export function useSubjectNotebook(source: SourceWithItems) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const pages = useNotePages();
  // Through the local replica: the Notebook must already know the folder when it opens.
  const createPage = useCreateNotePage();
  const config = useMutatePlannerConfig(source.id);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const own = (pages.data ?? []).filter((page) => page.kind === "folder" && page.shared_role !== "member");
  const folderOf = (subject: Subject) =>
    subject.notebook ? (own.find((page) => page.id === subject.notebook) ?? null) : null;

  const open = async (subject: Subject) => {
    // Without the page list there is no way to tell a missing folder from one that has not loaded yet.
    if (busy || !pages.data) return;
    const show = (folder: string) => void navigate({ to: "/writing", search: { folder } });
    const existing = folderOf(subject);
    if (existing) return show(existing.id);
    setBusy(true);
    setFailed(false);
    try {
      const create = async (body: { title: string; source_id?: string; parent_id?: string }) =>
        (await createPage.mutateAsync({ kind: "folder", ...body })).page.id;
      const linked = own.find((page) => (page as NotePage & { source_id?: string | null }).source_id === source.id);
      const parent = linked?.id ?? (await create({ title: source.title, source_id: source.id }));
      // A previous attempt may have made the folder and stopped before saving the link: reuse it, unless another
      // subject with the same name already owns it.
      const taken = new Set(
        (Array.isArray(source.config.disciplines) ? (source.config.disciplines as Subject[]) : [])
          .filter((entry) => entry.key !== subject.key)
          .map((entry) => entry.notebook),
      );
      const reusable = own.find(
        (page) => page.parent_id === parent && page.title === subject.label && !taken.has(page.id),
      );
      const folder = reusable?.id ?? (await create({ title: subject.label, parent_id: parent }));
      await config.mutateAsync({ op: "update_discipline", key: subject.key, notebook: folder });
      show(folder);
    } catch {
      setFailed(true);
      void qc.invalidateQueries({ queryKey: ["note_pages"] });
    } finally {
      setBusy(false);
    }
  };
  return { open, busy: busy || !pages.data, failed, linked: (subject: Subject) => !!folderOf(subject) };
}

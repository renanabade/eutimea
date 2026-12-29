// src/features/source/DeleteSource.tsx: the "Delete" row of a source's "⋯", the same one on Today, Cards, Areas and
// inside the source. It waits for the server before leaving the screen: an error stays in the open menu, next to the
// button that failed, instead of the card quietly coming back.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { useDeleteSource, useUpdateItem, type SourceWithItems } from "@/lib/sources";
import { useSourceLinks } from "./SourceLinks";

export function DeleteSource({ source, onDeleted }: { source: SourceWithItems; onDeleted: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteSource({ optimistic: false });
  // Tasks linked to the source live on the board: the person chooses whether they stay or go to the trash.
  const { linkedSectionId, taskSource } = useSourceLinks(source);
  const updateTask = useUpdateItem(taskSource?.id ?? "");
  const linkedTasks = (taskSource?.items ?? []).filter(
    (item) => linkedSectionId && item.payload.section === linkedSectionId && item.payload.state !== "trashed",
  );
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  if (source.shared_role === "member") return null;

  const run = async (trashTasks: boolean) => {
    setState("busy");
    try {
      if (trashTasks)
        for (const item of linkedTasks)
          await updateTask.mutateAsync({
            itemId: item.id,
            payload: { ...item.payload, section: "", state: "trashed" },
          });
      await remove.mutateAsync(source.id);
      onDeleted();
    } catch {
      setState("error");
    }
  };

  if (state === "busy")
    return (
      <p className="eut-omenu-note" role="status">
        {t("common.loading")}
      </p>
    );
  return (
    <>
      {state === "error" && (
        <p className="eut-omenu-note" role="alert">
          {t("card.deleteError")}
        </p>
      )}
      <ConfirmDelete
        wrapClassName="eut-omenu-del"
        label={t("common.delete")}
        triggerLabel={t("common.delete")}
        question={
          linkedTasks.length
            ? t("areas.confirmDeleteSourceTasks")
            : t("card.deleteQuestion", { name: displaySourceTitle(source, t) })
        }
        confirmLabel={linkedTasks.length ? t("tasks.keepTasks") : undefined}
        altLabel={linkedTasks.length ? t("tasks.deleteSectionWithTasks", { count: linkedTasks.length }) : undefined}
        onAlt={linkedTasks.length ? () => void run(true) : undefined}
        onConfirm={() => void run(false)}
      />
    </>
  );
}

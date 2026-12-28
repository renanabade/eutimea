import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCategories } from "@/lib/categories";
import type { LibraryShelf } from "@shared/reading/library";
import { categoryPath } from "@/features/areas/areasModel";
import { ReadingDialog } from "./ReadingDialog";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { useLibraryWrite } from "./libraryHooks";
import styles from "./reading.module.css";
export function ShelfEditor({
  shelf,
  initialArea,
  onClose,
}: {
  shelf?: LibraryShelf;
  initialArea?: string;
  onClose: (removed?: boolean) => void;
}) {
  const { t } = useTranslation(),
    categories = useCategories(),
    write = useLibraryWrite(),
    id = useRef(crypto.randomUUID());
  const [title, setTitle] = useState(shelf?.title ?? ""),
    [areas, setAreas] = useState(shelf?.area_ids ?? (initialArea ? [initialArea] : []));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const save = async (remove = false) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await write.mutateAsync(
        remove && shelf
          ? { type: "shelf.delete", id: shelf.id }
          : shelf
            ? { type: "shelf.update", id: shelf.id, data: { title: title.trim(), area_ids: areas } }
            : { type: "shelf.create", id: id.current, data: { title: title.trim(), area_ids: areas } },
      );
      onClose(remove);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <ReadingDialog title={t(shelf ? "reading.editShelf" : "reading.newShelf")} busy={busy} onClose={() => onClose()}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className={styles.fields} disabled={busy}>
          <label>
            {t("reading.shelfName")}
            <input autoFocus required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <p className={styles.help}>{t("reading.shelfHelp")}</p>
          <div className={styles.choices}>
            {(categories.data ?? []).map((area) => (
              <label key={area.id}>
                <input
                  type="checkbox"
                  checked={areas.includes(area.id)}
                  onChange={(e) =>
                    setAreas((v) => (e.target.checked ? [...v, area.id] : v.filter((id) => id !== area.id)))
                  }
                />
                {categoryPath(categories.data ?? [], area.id)}
              </label>
            ))}
          </div>
          {shelf && (
            <ConfirmDelete
              label={t("reading.removeShelf")}
              triggerLabel={t("reading.removeShelf")}
              question={t("reading.removeShelfConfirm")}
              onConfirm={() => void save(true)}
            />
          )}
        </fieldset>
        {error && <p role="alert">{t("source.changeError")}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={() => onClose()}>
            {t("common.cancel")}
          </button>
          <button className={styles.primary} disabled={busy || !title.trim()}>
            {t("common.save")}
          </button>
        </footer>
      </form>
    </ReadingDialog>
  );
}

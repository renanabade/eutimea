import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { useLibrary } from "./libraryHooks";
import { ShelfEditor } from "./ShelfEditor";
import type { LibraryShelf } from "@shared/reading/library";
import { SourceIcon } from "@/components/SourceIcon";
import styles from "@/features/areas/workspace.module.css";
export function ReadingShelfRows({ areaId }: { areaId?: string }) {
  const { t } = useTranslation(),
    library = useLibrary(),
    [editing, setEditing] = useState<LibraryShelf | null>(null);
  const shelves = (library.data?.shelves ?? []).filter((s) =>
    areaId ? s.area_ids.includes(areaId) : !s.area_ids.length,
  );
  if (!shelves.length) return null;
  return (
    <section className={styles.section}>
      <h3>{t("reading.shelves")}</h3>
      <ul className={styles.list}>
        {shelves.map((s) => (
          <li className={styles.row} key={s.id}>
            <Link className={styles.rowLink} to="/reading" search={{ shelf: s.id }}>
              <span className={styles.icon}>
                <SourceIcon type="reading_list" size={20} />
              </span>
              <div className={styles.rowCopy}>
                <h3>{s.title}</h3>
                <p>{t("reading.title")}</p>
              </div>
            </Link>
            {!s.shared && (
              <div className={styles.rowActions}>
                <button
                  type="button"
                  aria-label={t("reading.editShelf") + " · " + s.title}
                  onClick={() => setEditing(s)}
                >
                  {t("areas.manage.edit")}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {editing && <ShelfEditor shelf={editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LibraryShelf } from "@shared/reading/library";
import { ReadingDialog } from "./ReadingDialog";
import { normalizeTags } from "./libraryModel";
import { readingTags, type ReadingEntry } from "./useReadingCatalog";
import { useLibraryWrite } from "./libraryHooks";
import styles from "./reading.module.css";

export function BookEditor({
  book,
  shelves,
  suggestions,
  initialShelf,
  onClose,
}: {
  book?: ReadingEntry;
  shelves: LibraryShelf[];
  suggestions: string[];
  initialShelf?: LibraryShelf;
  onClose: () => void;
}) {
  const { t } = useTranslation(),
    write = useLibraryWrite();
  const [title, setTitle] = useState(book?.item.title ?? ""),
    [author, setAuthor] = useState(String(book?.item.payload.author ?? ""));
  const [tags, setTags] = useState(book ? readingTags(book) : []),
    [draft, setDraft] = useState("");
  const [selected, setSelected] = useState(book?.item.shelf_ids ?? (initialShelf ? [initialShelf.id] : []));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    id = useRef(crypto.randomUUID());
  const addTag = (value: string) => {
    setTags((v) => normalizeTags([...v, value]));
    setDraft("");
  };
  const save = async () => {
    if (busy || !title.trim()) return;
    setBusy(true);
    setError(false);
    try {
      const payload = { ...book?.item.payload, author: author.trim(), reading_tags: normalizeTags([...tags, draft]) };
      const data = { title: title.trim(), payload, shelf_ids: selected };
      await write.mutateAsync(
        book ? { type: "book.update", id: book.item.id, data } : { type: "book.create", id: id.current, data },
      );
      onClose();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const options = suggestions
    .filter(
      (v) =>
        !tags.some((tag) => tag.toLocaleLowerCase() === v.toLocaleLowerCase()) &&
        v.toLocaleLowerCase().includes(draft.toLocaleLowerCase()),
    )
    .slice(0, 8);
  return (
    <ReadingDialog title={t(book ? "reading.editBook" : "reading.addBook")} busy={busy} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy} className={styles.fields}>
          <label>
            {t("reading.bookTitle")}
            <input autoFocus required maxLength={280} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            {t("reading.author")}
            <input maxLength={300} value={author} onChange={(e) => setAuthor(e.target.value)} />
          </label>
          <div className={styles.categoryField}>
            <label htmlFor="reading-category">{t("reading.categories")}</label>
            <div className={styles.tags}>
              {tags.map((tag) => (
                <button
                  type="button"
                  key={tag}
                  onClick={() => setTags(tags.filter((v) => v !== tag))}
                  aria-label={t("reading.removeCategory", { name: tag })}
                >
                  {tag} <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
            <div className={styles.inline}>
              <input
                id="reading-category"
                maxLength={80}
                value={draft}
                placeholder={t("reading.categoryPlaceholder")}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (draft.trim()) addTag(draft);
                  }
                }}
              />
              <button type="button" disabled={!draft.trim()} onClick={() => addTag(draft)}>
                {t("common.add")}
              </button>
            </div>
            <div className={styles.suggestions}>
              {options.map((tag) => (
                <button type="button" key={tag} onClick={() => addTag(tag)}>
                  + {tag}
                </button>
              ))}
              {draft.trim() && !suggestions.some((s) => s.toLocaleLowerCase() === draft.trim().toLocaleLowerCase()) && (
                <button type="button" onClick={() => addTag(draft)}>
                  {t("reading.createCategory", { name: draft.trim() })}
                </button>
              )}
            </div>
            <p className={styles.help}>{t("reading.categoryHelp")}</p>
          </div>
          {shelves.length > 0 && (
            <details>
              <summary>{t("reading.organizeShelves")}</summary>
              <div className={styles.choices}>
                {shelves.map((shelf) => (
                  <label key={shelf.id}>
                    <input
                      type="checkbox"
                      disabled={shelf.shared}
                      checked={selected.includes(shelf.id)}
                      onChange={(e) =>
                        setSelected((v) => (e.target.checked ? [...v, shelf.id] : v.filter((id) => id !== shelf.id)))
                      }
                    />
                    {shelf.title}
                  </label>
                ))}
              </div>
            </details>
          )}
        </fieldset>
        {error && <p role="alert">{t("source.changeError")}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>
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

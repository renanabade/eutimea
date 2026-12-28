import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useReadingCatalog, readingTags as bookTags, type ReadingEntry as ReadingBook } from "./useReadingCatalog";
import { ReadingBookRow } from "./ReadingBookRow";
import { BookEditor } from "./BookEditor";
import { normalizeTags } from "./libraryModel";
import styles from "./reading.module.css";

export function ReadingTodayPanel() {
  const { t } = useTranslation(),
    catalog = useReadingCatalog();
  const [expanded, setExpanded] = useState(false),
    [editing, setEditing] = useState<ReadingBook | null>(null);
  const books = catalog.books.filter(
    (b) => !b.item.hidden && (catalog.stateOf(b) === "reading" || catalog.tracks.byItem.get(b.item.id)?.today),
  );
  if (!catalog.ready) return catalog.isError ? <p role="alert">{t("source.changeError")}</p> : null;
  if (!books.length) return null;
  return (
    <article className={`eut-source-card ${styles.today}`}>
      <header className={styles.todayHeading}>
        <h2>{t("reading.title")}</h2>
        <Link to="/reading">{t("reading.openLibrary")} →</Link>
      </header>
      {(expanded ? books : books.slice(0, 3)).map((book) => (
        <ReadingBookRow
          key={book.item.id}
          date={catalog.date}
          compact
          book={book}
          state={catalog.stateOf(book)}
          currentTrack={catalog.tracks.byItem.get(book.item.id)}
          onEdit={() => setEditing(book)}
        />
      ))}
      {books.length > 3 && (
        <button type="button" onClick={() => setExpanded((v) => !v)}>
          {t(expanded ? "reading.showLess" : "reading.showAll", { count: books.length })}
        </button>
      )}
      {editing && (
        <BookEditor
          book={editing}
          shelves={catalog.shelves}
          suggestions={normalizeTags(catalog.books.flatMap(bookTags))}
          onClose={() => setEditing(null)}
        />
      )}
    </article>
  );
}

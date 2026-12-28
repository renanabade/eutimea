import { useEffect, useState } from "react";
import { useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import type { LibraryShelf } from "@shared/reading/library";
import { useLibraryWrite } from "./libraryHooks";
import { useReadingConnection } from "@/lib/reading";

import { ReplicaSyncStatus, type RecoverableReplicaRuntime } from "@/features/local/ReplicaRecovery";
import { useReadingCatalog, readingTags as bookTags, type ReadingEntry as ReadingBook } from "./useReadingCatalog";
import { normalizeTags } from "./libraryModel";
import { BookEditor } from "./BookEditor";
import { ShelfEditor } from "./ShelfEditor";

import { ReadingBookRow } from "./ReadingBookRow";
import { Select } from "@/components/Select";
import styles from "./reading.module.css";

type View = "reading" | "queue" | "all" | "finished" | "paused" | "archived";
export function ReadingPage() {
  const search = useSearch({ strict: false }) as { shelf?: string };
  const { t } = useTranslation(),
    { data: user } = useAuth();
  const catalog = useReadingCatalog(),
    connection = catalog.connection;
  const legacy = useReadingConnection();
  const write = useLibraryWrite();
  const [view, setView] = useState<View>(search.shelf ? "all" : "reading");
  const [shelfId, setShelfId] = useState(search.shelf ?? ""),
    [category, setCategory] = useState("");
  const [query, setQuery] = useState(""),
    [editing, setEditing] = useState<ReadingBook | "new" | null>(null);
  const [shelfEditor, setShelfEditor] = useState<LibraryShelf | "new" | null>(null);
  const [queueBusy, setQueueBusy] = useState(false),
    [error, setError] = useState(false);
  useEffect(() => {
    setShelfId(search.shelf ?? "");
    if (search.shelf) setView("all");
  }, [search.shelf]);
  const shelves = catalog.shelves,
    shelf = shelves.find((s) => s.id === shelfId),
    order = catalog.queue;
  const queue = order.flatMap((id) => {
    const book = catalog.books.find((b) => b.item.id === id);
    return book && !book.item.hidden && !["reading", "finished", "paused", "abandoned"].includes(catalog.stateOf(book))
      ? [book]
      : [];
  });
  const saveQueue = async (next: string[]) => {
    if (queueBusy) return;
    setQueueBusy(true);
    setError(false);
    try {
      await write.mutateAsync({ type: "queue.set", id: user!.id, data: { book_ids: next } });
    } catch (err) {
      setError(true);
      throw err;
    } finally {
      setQueueBusy(false);
    }
  };
  const allTags = normalizeTags(catalog.books.flatMap(bookTags)).sort((a, b) => a.localeCompare(b));
  const inView = (book: ReadingBook) =>
    view === "archived"
      ? book.item.hidden
      : !book.item.hidden &&
        (view === "all" ||
          (view === "reading" && catalog.stateOf(book) === "reading") ||
          (view === "finished" && catalog.stateOf(book) === "finished") ||
          (view === "paused" && ["paused", "abandoned"].includes(catalog.stateOf(book))));
  const base = view === "queue" ? queue : catalog.books.filter(inView);
  const visible = base.filter(
    (book) =>
      (!shelf || book.item.shelf_ids.includes(shelf.id)) &&
      (!category || bookTags(book).some((tag) => tag.toLocaleLowerCase() === category.toLocaleLowerCase())) &&
      (!query.trim() ||
        [book.item.title, book.item.payload.author, ...bookTags(book)]
          .join(" ")
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())),
  );
  const count = (v: View) =>
    v === "queue"
      ? queue.length
      : catalog.books.filter((b) => !b.item.hidden && (v === "all" || catalog.stateOf(b) === v)).length;
  const move = async (id: string, offset: number) => {
    const ids = queue.map((b) => b.item.id),
      index = ids.indexOf(id),
      target = index + offset;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    await saveQueue([...ids, ...order.filter((id) => !ids.includes(id))]);
  };
  return (
    <section className={styles.page}>
      <header className={styles.heading}>
        <h1>{t("reading.title")}</h1>
        <button type="button" disabled={!catalog.ready} className={styles.primary} onClick={() => setEditing("new")}>
          + {t("reading.addBook")}
        </button>
      </header>
      <ReplicaSyncStatus
        state={connection.state}
        runtime={connection.runtime as RecoverableReplicaRuntime | null}
        name={t("reading.title")}
      />
      {legacy.state.pending > 0 && (
        <ReplicaSyncStatus
          state={legacy.state}
          runtime={legacy.runtime as RecoverableReplicaRuntime | null}
          name={t("reading.title")}
        />
      )}
      <nav className={styles.tabs} aria-label={t("reading.views")}>
        {(["reading", "queue", "all", "finished"] as View[]).map((v) => (
          <button type="button" key={v} aria-pressed={view === v} onClick={() => setView(v)}>
            {t(`reading.view.${v}`)}
            <span>{count(v)}</span>
          </button>
        ))}
      </nav>
      {catalog.books.length > 0 && (
        <div className={styles.filters}>
          <label className={styles.search}>
            <span className="eut-sr-only">{t("reading.search")}</span>
            <input
              type="search"
              placeholder={t("reading.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {/* A filter with nothing to choose does not appear; the selector is the same as in the rest of the app. */}
          {(allTags.length > 0 || category) && (
            <Select
              className={styles.filterSelect}
              ariaLabel={t("reading.categories")}
              value={category}
              onChange={setCategory}
              options={[
                { value: "", label: t("reading.allCategories") },
                ...allTags.map((tag) => ({ value: tag, label: tag })),
              ]}
            />
          )}
          {(shelves.length > 0 || shelfId) && (
            <Select
              className={styles.filterSelect}
              ariaLabel={t("reading.shelves")}
              value={shelfId}
              onChange={setShelfId}
              options={[
                { value: "", label: t("reading.allShelves") },
                ...shelves.map((s) => ({ value: s.id, label: s.title })),
              ]}
            />
          )}
        </div>
      )}
      <div className={styles.secondary}>
        <div>
          <button type="button" aria-pressed={view === "paused"} onClick={() => setView("paused")}>
            {t("reading.view.paused")}
          </button>
          <button type="button" aria-pressed={view === "archived"} onClick={() => setView("archived")}>
            {t("reading.view.archived")}
          </button>
        </div>
        <div>
          {shelf && !shelf.shared && (
            <button type="button" onClick={() => setShelfEditor(shelf)}>
              {t("reading.editShelf")}
            </button>
          )}
          <button type="button" onClick={() => setShelfEditor("new")}>
            + {t("reading.newShelf")}
          </button>
        </div>
      </div>
      {(error || catalog.isError) && <p role="alert">{t("source.changeError")}</p>}
      {!catalog.ready && !catalog.isError ? (
        <p role="status">{t("common.loading")}</p>
      ) : visible.length ? (
        <div className={styles.books}>
          {visible.map((book) => (
            <ReadingBookRow
              key={book.item.id}
              date={catalog.date}
              book={book}
              state={catalog.stateOf(book)}
              currentTrack={catalog.tracks.byItem.get(book.item.id)}
              queued={queue.some((entry) => entry.item.id === book.item.id)}
              queueBusy={queueBusy}
              onEdit={() => setEditing(book)}
              onQueue={() =>
                saveQueue(
                  queue.some((entry) => entry.item.id === book.item.id)
                    ? order.filter((id) => id !== book.item.id)
                    : [...order.filter((id) => id !== book.item.id), book.item.id],
                )
              }
              queueMove={
                view === "queue"
                  ? {
                      up:
                        queue.findIndex((b) => b.item.id === book.item.id) > 0
                          ? () => move(book.item.id, -1)
                          : undefined,
                      down:
                        queue.findIndex((b) => b.item.id === book.item.id) < queue.length - 1
                          ? () => move(book.item.id, 1)
                          : undefined,
                    }
                  : undefined
              }
              onRemoveShelf={
                shelf && !shelf.shared
                  ? async () => {
                      await write.mutateAsync({
                        type: "book.update",
                        id: book.item.id,
                        data: { shelf_ids: book.item.shelf_ids.filter((id) => id !== shelf.id) },
                      });
                    }
                  : undefined
              }
            />
          ))}
        </div>
      ) : (
        catalog.ready && (
          <div className={styles.empty}>
            <h2>{t(query || category || shelf ? "reading.noMatches" : `reading.empty.${view}`)}</h2>
            {catalog.books.length === 0 ? (
              <button type="button" onClick={() => setEditing("new")}>
                + {t("reading.addBook")}
              </button>
            ) : (
              view !== "all" && (
                <button type="button" onClick={() => setView("all")}>
                  {t("reading.openLibrary")}
                </button>
              )
            )}
          </div>
        )
      )}
      {editing && (
        <BookEditor
          book={editing === "new" ? undefined : editing}
          initialShelf={editing === "new" ? shelf : undefined}
          shelves={shelves}
          suggestions={allTags}
          onClose={() => {
            setEditing(null);
            if (editing === "new") setView("all");
          }}
        />
      )}
      {shelfEditor && (
        <ShelfEditor
          shelf={shelfEditor === "new" ? undefined : shelfEditor}
          onClose={(removed) => {
            setShelfEditor(null);
            if (removed) {
              setShelfId("");
            }
          }}
        />
      )}
    </section>
  );
}

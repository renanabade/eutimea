import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ReadingState } from "@/lib/readingTracks";
import { useLibraryWrite } from "./libraryHooks";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { readingTags, type ReadingEntry, type ReadingViewTrack } from "./useReadingCatalog";
import styles from "./reading.module.css";

export function ReadingBookRow({
  book,
  state,
  currentTrack: track,
  compact,
  queued,
  queueBusy,
  onQueue,
  onEdit,
  queueMove,
  onRemoveShelf,
  date,
}: {
  book: ReadingEntry;
  state: ReadingState;
  currentTrack?: ReadingViewTrack;
  compact?: boolean;
  queued?: boolean;
  queueBusy?: boolean;
  date: string;
  onQueue?: () => Promise<void>;
  onEdit: () => void;
  queueMove?: { up?: () => Promise<void>; down?: () => Promise<void> };
  onRemoveShelf?: () => Promise<void>;
}) {
  const { t } = useTranslation(),
    write = useLibraryWrite();
  const update = (data: { hidden: boolean }) => write.mutateAsync({ type: "book.update", id: book.item.id, data });
  const progress = (data: {
    page?: number | null;
    percent?: number | null;
    status?: "reading" | "paused" | "want_to_read";
  }) => write.mutateAsync({ type: "activity.update", id: book.item.id, data });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await action();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const start = () =>
    write.mutateAsync({ type: "activity.start", id: book.item.id, data: { track_id: crypto.randomUUID() } });
  const markToday = async () => {
    if (!track) await start();
    await write.mutateAsync({ type: "activity.today", id: book.item.id, data: { local_date: date } });
  };
  const finish = async () => {
    if (!track) await start();
    await write.mutateAsync({ type: "activity.finish", id: book.item.id, data: {} });
  };
  const tags = readingTags(book);
  return (
    <article className={styles.book} data-compact={compact || undefined}>
      <div className={styles.bookIdentity}>
        <button className={styles.bookTitle} type="button" onClick={onEdit}>
          {book.item.title}
        </button>
        {typeof book.item.payload.author === "string" && book.item.payload.author && <p>{book.item.payload.author}</p>}
        {!compact && tags.length > 0 && (
          <div className={styles.tags}>
            {tags.map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
        )}
        <div className={styles.bookMeta}>
          <span>
            {t(
              queued
                ? "reading.view.queue"
                : state === "want_to_read" && !track
                  ? "reading.inLibrary"
                  : `source.reading.state.${state}`,
            )}
          </span>
          {track?.progress_page != null && <span>{t("reading.pageValue", { page: track.progress_page })}</span>}
          {track?.progress_percent != null && <span>{track.progress_percent}%</span>}
        </div>
        {!compact && typeof book.item.payload.module === "string" && (
          <p className={styles.help}>{book.item.payload.module}</p>
        )}
      </div>
      <div className={styles.bookActions}>
        <fieldset disabled={busy}>
          {book.item.hidden ? (
            <button type="button" onClick={() => void run(() => update({ hidden: false }))}>
              {t("reading.restore")}
            </button>
          ) : state === "reading" ? (
            <button
              type="button"
              className={styles.readToday}
              disabled={track?.today}
              data-done={track?.today || undefined}
              onClick={() => void run(markToday)}
            >
              {track?.today ? "✓ " : ""}
              {t(track?.today ? "source.reading.readTodayDone" : "source.reading.readToday")}
            </button>
          ) : (
            <button type="button" onClick={() => void run(start)}>
              {t(
                state === "finished"
                  ? "source.reading.reread"
                  : state === "paused"
                    ? "reading.resume"
                    : "reading.start",
              )}
            </button>
          )}
          {!compact && onQueue && !book.item.hidden && !["reading", "finished"].includes(state) && (
            <button
              type="button"
              disabled={queueBusy}
              onClick={() =>
                void run(async () => {
                  if (!queued && track && ["paused", "abandoned"].includes(state))
                    await progress({ status: "want_to_read" });
                  await onQueue();
                })
              }
            >
              {t(queued ? "reading.removeQueue" : "reading.addQueue")}
            </button>
          )}
          {queueMove && (
            <div className={styles.inline}>
              <button
                type="button"
                disabled={!queueMove.up || queueBusy}
                aria-label={t("reading.moveUp", { name: book.item.title })}
                onClick={() => queueMove.up && void run(queueMove.up)}
              >
                ↑
              </button>
              <button
                type="button"
                disabled={!queueMove.down || queueBusy}
                aria-label={t("reading.moveDown", { name: book.item.title })}
                onClick={() => queueMove.down && void run(queueMove.down)}
              >
                ↓
              </button>
            </div>
          )}
        </fieldset>
        <details className={styles.bookDetails}>
          <summary>{t("reading.details")}</summary>
          <fieldset disabled={busy}>
            <button type="button" onClick={onEdit}>
              {t("reading.editBook")}
            </button>
            {state !== "finished" && !book.item.hidden && (
              <>
                {state === "reading" && (
                  <button
                    type="button"
                    onClick={() =>
                      void run(async () => {
                        if (!track) await start();
                        await progress({ status: "paused" });
                      })
                    }
                  >
                    {t("reading.pause")}
                  </button>
                )}
                <button type="button" onClick={() => void run(finish)}>
                  {t("source.reading.finish")}
                </button>
              </>
            )}
            {track && state !== "finished" && (
              <form
                className={styles.progress}
                key={`${track.id}:${track.progress_page}:${track.progress_percent}`}
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  void run(() =>
                    progress({
                      page: data.get("page") === "" ? null : Number(data.get("page")),
                      percent: data.get("percent") === "" ? null : Number(data.get("percent")),
                    }),
                  );
                }}
              >
                <label>
                  {t("source.reading.page")}
                  <input type="number" name="page" min="0" step="1" defaultValue={track.progress_page ?? ""} />
                </label>
                <label>
                  %
                  <input
                    type="number"
                    name="percent"
                    min="0"
                    max="100"
                    step="0.1"
                    defaultValue={track.progress_percent ?? ""}
                  />
                </label>
                <button>{t("common.save")}</button>
              </form>
            )}
            {track && <p className={styles.help}>{t("reading.history", { count: track.history_count })}</p>}
            {onRemoveShelf && (
              <button type="button" onClick={() => void run(onRemoveShelf)}>
                {t("reading.removeFromShelf")}
              </button>
            )}
            {!book.item.hidden && (
              <button type="button" onClick={() => void run(() => update({ hidden: true }))}>
                {t("reading.archive")}
              </button>
            )}
            <ConfirmDelete
              label={t("reading.deleteBook")}
              triggerLabel={t("reading.deleteBook")}
              question={t("reading.deleteBookConfirm")}
              onConfirm={() => void run(() => write.mutateAsync({ type: "book.delete", id: book.item.id }))}
            />
          </fieldset>
        </details>
      </div>
      {error && <p role="alert">{t("source.changeError")}</p>}
    </article>
  );
}

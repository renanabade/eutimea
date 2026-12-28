import { currentLibraryTrack, libraryBookState, type LibraryBook, type LibraryTrack } from "@shared/reading/library";
import { useAuth } from "@/lib/auth";
import { isoDayInTimeZone, useToday } from "@/lib/useToday";
import { useLibrary } from "./libraryHooks";
export type ReadingEntry = { item: LibraryBook };
export type ReadingViewTrack = LibraryTrack & { today: boolean; daily_entries: number; history_count: number };
export const readingTags = (book: ReadingEntry): string[] =>
  Array.isArray(book.item.payload.reading_tags)
    ? book.item.payload.reading_tags.filter((v): v is string => typeof v === "string")
    : [];
export function useReadingCatalog() {
  const library = useLibrary(),
    { data: user } = useAuth(),
    today = useToday(),
    date = isoDayInTimeZone(today, user?.time_zone);
  const activities = library.data?.activities ?? [];
  const byItem = new Map<string, ReadingViewTrack>();
  for (const activity of activities) {
    const track = currentLibraryTrack(activity);
    if (track)
      byItem.set(activity.id, {
        ...track,
        today: track.days.some((d) => d.local_date === date),
        daily_entries: track.days.length,
        history_count: activity.tracks.reduce((n, t) => n + t.days.length, 0),
      });
  }
  return {
    ...library,
    books: (library.data?.books ?? []).map((item) => ({ item })),
    shelves: library.data?.shelves ?? [],
    queue: library.data?.queue.book_ids ?? [],
    tracks: { byItem },
    stateOf: (book: ReadingEntry) =>
      libraryBookState(
        book.item,
        activities.find((a) => a.id === book.item.id),
      ),
    date,
  };
}
